import type { PARRenderer } from '../../../src/index';

/** One display frame. Cumulative counters stay cumulative; the summary takes differences. */
export interface Frame {
  /** Ms since the run started, and since the previous frame. */
  at: number;
  gap: number;
  media: number;
  /** PAR's own render time for a new PAR frame (null when PAR drew nothing new since the last display frame). */
  parMs: number | null;
  lines: number;
  pending: number;
  built: number;
  missed: number;
  stalls: number;
  spriteMB: number;
}

/** A long animation frame (Chromium): where the page thread spent it. */
export interface Loaf {
  at: number;
  dur: number;
  /** Ms of scripts, of style + layout; top scripts by duration (function and file name only). */
  scriptMs: number;
  layoutMs: number;
  top: Array<{ name: string; ms: number }>;
}

export interface Sampled { frames: Frame[]; loafs: Loaf[]; loafSupported: boolean; heapStart: number | null; heapEnd: number | null; heapMax: number | null; droppedVideo: number | null }

const heapMB = (): number | null => {
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return m ? Math.round(m.usedJSHeapSize / 1048576) : null;
};

interface LoafEntry extends PerformanceEntry {
  styleAndLayoutStart: number;
  scripts: Array<{ duration: number; invoker: string; sourceFunctionName: string; sourceURL: string; forcedStyleAndLayoutDuration: number }>;
}

const scriptName = (s: LoafEntry['scripts'][number]): string => {
  const file = (s.sourceURL || '').split('/').pop()?.split('?')[0] ?? '';
  return `${s.sourceFunctionName || s.invoker || 'anonymous'}${file ? ` (${file})` : ''}`;
};

/** Records every display frame (rAF) and the long animation frames of a run. Reads PAR once per frame. */
export class Sampler {
  private frames: Frame[] = [];
  private loafs: Loaf[] = [];
  private obs: PerformanceObserver | null = null;
  private loafOk = false;
  private t0 = 0;
  private last = 0;
  private raf = 0;
  private serial = -1;
  private heap0: number | null = null;
  private heapMax: number | null = null;
  private dropped0: number | null = null;

  constructor(private readonly par: PARRenderer, private readonly media: () => number, private readonly video: HTMLVideoElement | null) {}

  start(): void {
    this.t0 = performance.now();
    this.par.setDiagnostics(true);
    this.heap0 = this.heapMax = heapMB();
    this.dropped0 = this.video?.getVideoPlaybackQuality?.().droppedVideoFrames ?? null;
    try {
      this.obs = new PerformanceObserver((list) => this.record(list.getEntries() as LoafEntry[]));
      this.obs.observe({ type: 'long-animation-frame', buffered: false });
      this.loafOk = true;
    } catch { this.obs = null; }
    const tick = (now: number): void => { this.add(now); this.raf = requestAnimationFrame(tick); };
    this.raf = requestAnimationFrame(tick);
  }

  private record(entries: LoafEntry[]): void {
    for (const e of entries) {
      const end = e.startTime + e.duration;
      const scriptMs = e.scripts.reduce((sum, x) => sum + x.duration, 0);
      const layoutMs = e.styleAndLayoutStart > 0 ? end - e.styleAndLayoutStart : 0;
      const top = [...e.scripts].sort((a, b) => b.duration - a.duration).slice(0, 3).map((x) => ({ name: scriptName(x), ms: Math.round(x.duration) }));
      this.loafs.push({ at: Math.round(e.startTime - this.t0), dur: Math.round(e.duration), scriptMs: Math.round(scriptMs), layoutMs: Math.round(layoutMs), top });
    }
  }

  private add(now: number): void {
    const m = this.par.getMetrics();
    const r = m.render;
    const d = this.par.getDiagnostics();
    let parMs: number | null = null;
    if (d && d.serial !== this.serial) { this.serial = d.serial; parMs = Math.round(d.renderMs * 100) / 100; }
    const heap = heapMB();
    if (heap !== null) this.heapMax = Math.max(this.heapMax ?? 0, heap);
    if (this.last > 0) {
      this.frames.push({
        at: Math.round((now - this.t0) * 10) / 10, gap: Math.round((now - this.last) * 10) / 10, media: this.media(), parMs,
        lines: m.activeLines, pending: r.pending, built: r.workerBuilt, missed: r.missedTotal, stalls: r.stalls, spriteMB: Math.round(r.spriteBytes / 1048576),
      });
    }
    this.last = now;
  }

  stop(): Sampled {
    cancelAnimationFrame(this.raf);
    if (this.obs) { this.record(this.obs.takeRecords() as LoafEntry[]); this.obs.disconnect(); }
    this.par.setDiagnostics(false);
    const dropped = this.video?.getVideoPlaybackQuality?.().droppedVideoFrames;
    return {
      frames: this.frames, loafs: this.loafs, loafSupported: this.loafOk, heapStart: this.heap0, heapEnd: heapMB(), heapMax: this.heapMax,
      droppedVideo: dropped !== undefined && this.dropped0 !== null ? dropped - this.dropped0 : null,
    };
  }
}
