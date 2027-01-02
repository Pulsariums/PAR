/** Rolling frame times (ms) of the last `size` drawn frames: what `getMetrics().render.frameMs` reports. */
export class FrameStats {
  private readonly buf: number[] = [];
  private pos = 0;

  constructor(private readonly size = 120) {}

  /** Runs `fn` and records how long it took. */
  time(fn: () => void): void {
    const t0 = performance.now();
    fn();
    this.record(performance.now() - t0);
  }

  record(ms: number): void {
    if (this.buf.length < this.size) this.buf.push(ms);
    else this.buf[this.pos] = ms;
    this.pos = (this.pos + 1) % this.size;
  }

  /** Nearest-rank percentile of the window (0 when empty). */
  percentile(p: number): number {
    if (this.buf.length === 0) return 0;
    const a = this.buf.slice().sort((x, y) => x - y);
    return a[Math.min(a.length - 1, Math.floor(a.length * p))];
  }

  snapshot(): { p50: number; p95: number; samples: number } {
    const r = (n: number): number => Math.round(n * 100) / 100;
    return { p50: r(this.percentile(0.5)), p95: r(this.percentile(0.95)), samples: this.buf.length };
  }

  clear(): void {
    this.buf.length = 0;
    this.pos = 0;
  }
}

export interface LateFrameSnapshot {
  lateFrames: number;
  late1Frames: number;
  maxLateMs: number;
  frameGap: { p50: number; p95: number; samples: number };
  drawMs: { p50: number; p95: number; max: number; samples: number };
  frameBudgetMs: number;
  samples: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Wall-clock lateness of rendered frames against their media time and the target frame budget.
 *
 * The media clock anchors a wall position (`anchorWall + (mediaMs - anchorMedia) / rate`): a frame for media time `t`
 * should finish at that wall time, so lateness is `end - target`. This works for rAF, requestVideoFrameCallback, video
 * clocks and custom clocks without the Scheduler telling us its emit time, and is independent of the rendering path
 * (DOM or canvas) and display scaling. A seek, pause, backward jump or clock discontinuity re-anchors (that frame is
 * measured by its own draw time only); non-advancing repeated draws do not accumulate lateness.
 */
export class LateFrameMeter {
  private readonly gaps: number[] = [];
  private readonly draws: number[] = [];
  private readonly lates: number[] = [];
  private gapPos = 0;
  private framePos = 0;
  private anchorWall = 0;
  private anchorMedia = 0;
  private lastMedia = -Infinity;
  private lastStart = -Infinity;
  private anchored = false;
  private budget = 0;

  constructor(private readonly size = 120) {}

  /** Records one rendered frame. `start`/`end` are wall ms, `mediaMs` playback media ms before timeOffset/frame snapping. */
  record(start: number, end: number, mediaMs: number, budgetMs: number, rate = 1): void {
    if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(mediaMs)) return;
    const budget = budgetMs > 0 && Number.isFinite(budgetMs) ? budgetMs : 0;
    this.budget = budget;
    const draw = Math.max(0, end - start);
    if (this.lastMedia !== -Infinity) {
      const gap = start - this.lastStart;
      if (gap > 0 && gap <= 250) this.gapPos = pushRing(this.gaps, gap, this.gapPos, this.size); // hidden tab gaps are not pacing
    }
    this.lastStart = start;

    const r = rate > 0 && Number.isFinite(rate) ? rate : 1;
    if (!this.anchored || mediaMs <= this.lastMedia) {
      this.anchorWall = start;
      this.anchorMedia = mediaMs;
      this.anchored = true;
    } else {
      const expectedMedia = this.anchorMedia + (start - this.anchorWall) * r;
      // More than a few frames of drift means a seek/clock jump or a paused clock: start a new baseline.
      const tolerance = Math.max(200, Math.max(budget, 1000 / 60) * 4 * Math.max(1, r));
      if (Math.abs(mediaMs - expectedMedia) > tolerance) {
        this.anchorWall = start;
        this.anchorMedia = mediaMs;
      }
    }
    this.lastMedia = mediaMs;
    const targetWall = this.anchorWall + (mediaMs - this.anchorMedia) / r;
    const late = Math.max(0, end - targetWall);
    const p = this.framePos;
    if (this.lates.length < this.size) {
      this.lates.push(late);
      this.draws.push(draw);
    } else {
      this.lates[p] = late;
      this.draws[p] = draw;
    }
    this.framePos = (p + 1) % this.size;
  }

  private percentiles(buf: number[]): { p50: number; p95: number; samples: number } {
    if (buf.length === 0) return { p50: 0, p95: 0, samples: 0 };
    const a = buf.slice().sort((x, y) => x - y);
    const at = (p: number): number => round2(a[Math.min(a.length - 1, Math.floor(a.length * p))]);
    return { p50: at(0.5), p95: at(0.95), samples: a.length };
  }

  snapshot(): LateFrameSnapshot {
    const budget = this.budget;
    let lateFrames = 0;
    let late1Frames = 0;
    let maxLateMs = 0;
    for (const v of this.lates) {
      if (v > maxLateMs) maxLateMs = v;
      if (budget > 0 && v > budget * 0.5) lateFrames++;
      if (budget > 0 && v > budget) late1Frames++;
    }
    const d = this.percentiles(this.draws);
    return {
      lateFrames,
      late1Frames,
      maxLateMs: round2(maxLateMs),
      frameGap: this.percentiles(this.gaps),
      drawMs: { p50: d.p50, p95: d.p95, max: round2(this.draws.length ? Math.max(...this.draws) : 0), samples: d.samples },
      frameBudgetMs: round2(budget),
      samples: this.lates.length,
    };
  }

  clear(): void {
    this.gaps.length = 0;
    this.draws.length = 0;
    this.lates.length = 0;
    this.gapPos = 0;
    this.framePos = 0;
    this.anchorWall = 0;
    this.anchorMedia = 0;
    this.lastMedia = -Infinity;
    this.lastStart = -Infinity;
    this.anchored = false;
    this.budget = 0;
  }
}

const pushRing = (buf: number[], value: number, pos: number, size: number): number => {
  if (buf.length < size) buf.push(value);
  else buf[pos] = value;
  return (pos + 1) % size;
};
