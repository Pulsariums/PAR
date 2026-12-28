import type { PARRenderer } from '../../../src/index';

/** One display frame. Cumulative counters stay cumulative; the summary takes differences. */
export interface Frame {
  /** Ms since the run started, and since the previous frame. */
  at: number;
  gap: number;
  /** Subtitle time PAR was asked for, and the media time of the video / virtual video picture on screen. */
  media: number;
  videoMedia: number;
  /** Media time of the frame PAR drew last (diagnostics), null before the first. */
  parMedia: number | null;
  /** PAR's own work for a new PAR frame (null when PAR drew nothing new since the last display frame). */
  parMs: number | null;
  prepareMs: number | null;
  sceneMs: number | null;
  domMs: number | null;
  canvasMs: number | null;
  lines: number;
  domLines: number;
  canvasLines: number;
  pending: number;
  missing: number;
  built: number;
  missed: number;
  stalls: number;
  hits: number;
  misses: number;
  evictions: number;
  shed: number;
  dropped: number;
  fillMpx: number;
  spriteMB: number;
  heapMB: number | null;
  /** Ms the last frame spent drawing sprites; seconds ahead of the playhead that everything planned is built; frames held for a sprite; ms the video was held. */
  compositeMs: number;
  readyS: number;
  held: number;
  stallMs: number;
  /** Share of the last second the page thread spent in long animation frames (%), null where the browser does not report them. */
  busyPct: number | null;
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

export const heapMB = (): number | null => {
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return m ? Math.round((m.usedJSHeapSize / 1048576) * 10) / 10 : null;
};

interface LoafEntry extends PerformanceEntry {
  styleAndLayoutStart: number;
  scripts: Array<{ duration: number; invoker: string; sourceFunctionName: string; sourceURL: string }>;
}

const scriptName = (s: LoafEntry['scripts'][number]): string => {
  const file = (s.sourceURL || '').split('/').pop()?.split('?')[0] ?? '';
  return `${s.sourceFunctionName || s.invoker || 'anonymous'}${file ? ` (${file})` : ''}`;
};

const r2 = (n: number | null | undefined): number | null => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : null);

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
  /** Called after each recorded frame (the live panel). */
  onFrame: ((f: Frame) => void) | null = null;

  constructor(private readonly par: PARRenderer, private readonly media: () => number, private readonly videoMedia: () => number, private readonly video: HTMLVideoElement | null) {}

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
    const fresh = !!d && d.serial !== this.serial;
    if (d) this.serial = d.serial;
    const heap = heapMB();
    if (heap !== null) this.heapMax = Math.max(this.heapMax ?? 0, heap);
    if (this.last > 0) {
      const f: Frame = {
        at: Math.round((now - this.t0) * 10) / 10, gap: Math.round((now - this.last) * 10) / 10, media: this.media(), videoMedia: this.videoMedia(),
        parMedia: d ? d.media : null, parMs: fresh ? r2(d!.renderMs) : null,
        prepareMs: fresh ? r2(d!.prepareMs) : null, sceneMs: fresh ? r2(d!.sceneMs) : null, domMs: fresh ? r2(d!.domMs) : null, canvasMs: fresh ? r2(d!.canvasMs) : null,
        lines: m.activeLines, domLines: r.domLines, canvasLines: r.canvasLines, pending: r.pending, missing: r.missing, built: r.workerBuilt, missed: r.missedTotal,
        stalls: r.stalls, hits: r.spriteHits, misses: r.spriteMisses, evictions: r.evictions, shed: r.shed, dropped: r.detailDropped, fillMpx: r.fillMpx,
        spriteMB: Math.round((r.spriteBytes / 1048576) * 100) / 100, heapMB: heap,
        compositeMs: r2(r.compositeMs) ?? 0, readyS: Math.round(Math.min(r.readyMs, 3600000) / 100) / 10, held: r.held, stallMs: Math.round(r.stallMs),
        busyPct: this.loafOk ? this.busy(now - this.t0) : null,
      };
      this.frames.push(f);
      this.onFrame?.(f);
    }
    this.last = now;
  }

  /** Percent of the second before `at` covered by long animation frames. */
  private busy(at: number): number {
    let ms = 0;
    for (let i = this.loafs.length - 1; i >= 0; i--) {
      const l = this.loafs[i]!;
      if (l.at + l.dur < at - 1000) break;
      ms += Math.max(0, Math.min(l.at + l.dur, at) - Math.max(l.at, at - 1000));
    }
    return Math.min(100, Math.round(ms / 10));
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
