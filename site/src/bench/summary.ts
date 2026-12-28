import type { Frame, Loaf, Sampled } from './sampler';

/** Where one slow frame's time went. Each part is measured; parts can overlap (a GC pause runs inside a script). */
export interface Cause { kind: 'par' | 'script' | 'layout' | 'gc' | 'pending' | 'off-main'; ms?: number; mb?: number; count?: number; detail?: string }

export interface LongFrame {
  /** Subtitle time (s) and how long the frame took (ms). */
  media: number;
  ms: number;
  causes: Cause[];
  top: Array<{ name: string; ms: number }>;
}

export interface Series { at: number[]; frameMs: number[]; heapMB: Array<number | null>; spriteMB: number[] }

export interface RunStats {
  frames: number;
  fps: number;
  frameMs: { p50: number; p95: number; p99: number; max: number };
  over33: number;
  over50: number;
  parMs: { p50: number; p95: number; max: number };
  /** Sync: frames where PAR showed an older video frame than the picture, and the largest lag (ms). */
  behindFrames: number;
  behindMaxMs: number;
  /** Ms from asking for the region's lead-in time to PAR's first frame there (seek to picture). */
  seekMs: number | null;
  /** Ms from create() to the renderer being ready (fonts loaded) on this run's fresh renderer. */
  startMs: number | null;
  /** Ms drawing sprites per frame; the least time ahead of the playhead that everything planned was built (s); frames held for a sprite; ms the video was held. */
  compositeMs: { p95: number; max: number };
  readyMinS: number | null;
  held: number;
  stallMs: number;
  /** Share of the region the page thread spent in long animation frames (%), null where not reported. */
  mainBusyPct: number | null;
  pendingMax: number;
  missingFrames: number;
  built: number;
  missed: number;
  stalls: number;
  spriteMBMax: number;
  heapMB: { start: number | null; end: number | null; max: number | null };
  droppedVideo: number | null;
  detail: { domLinesMax: number; canvasLinesMax: number; spriteHits: number; spriteMisses: number; evictions: number; shedFrames: number; detailDropped: number; fillMpxMax: number };
  longFrames: LongFrame[];
  series: Series;
}

export const quantile = (sorted: readonly number[], q: number): number => {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i]!;
};

const r1 = (n: number): number => Math.round(n * 10) / 10;

/** A heap drop this large between two frames is a garbage collection that ran in between. */
const GC_DROP_MB = 2;

/** What one slow frame spent its time on: PAR's own work, other script, style/layout, a GC, sprites not ready, or nothing on the page thread. */
export const causesOf = (f: Frame, prev: Frame | null, loafs: readonly Loaf[], supported: boolean): Pick<LongFrame, 'causes' | 'top'> => {
  const causes: Cause[] = [];
  if (f.parMs !== null && f.parMs >= 1) {
    const parts = [['prepare', f.prepareMs], ['scene', f.sceneMs], ['dom', f.domMs], ['canvas', f.canvasMs]].filter(([, v]) => typeof v === 'number' && (v as number) >= 0.5).map(([k, v]) => `${k} ${r1(v as number)}`);
    causes.push({ kind: 'par', ms: r1(f.parMs), ...(parts.length ? { detail: parts.join(', ') } : {}) });
  }
  let top: LongFrame['top'] = [];
  const from = f.at - f.gap;
  const hits = loafs.filter((l) => l.at < f.at && l.at + l.dur > from);
  if (supported) {
    const script = hits.reduce((s, l) => s + l.scriptMs, 0);
    const layout = hits.reduce((s, l) => s + l.layoutMs, 0);
    if (script >= 1) causes.push({ kind: 'script', ms: Math.round(script) });
    if (layout >= 1) causes.push({ kind: 'layout', ms: Math.round(layout) });
    top = hits.flatMap((l) => l.top).sort((a, b) => b.ms - a.ms).slice(0, 3);
  }
  if (prev && prev.heapMB !== null && f.heapMB !== null && prev.heapMB - f.heapMB >= GC_DROP_MB) causes.push({ kind: 'gc', mb: r1(prev.heapMB - f.heapMB) });
  if (f.missing > 0 || f.pending > 0) causes.push({ kind: 'pending', count: f.missing > 0 ? f.missing : f.pending, detail: f.missing > 0 ? 'missing' : 'queued' });
  if (supported && !hits.length && !causes.some((c) => c.kind === 'par' || c.kind === 'gc')) causes.push({ kind: 'off-main' });
  return { causes, top };
};

const LONG_LISTED = 10;
const SERIES_STEP_MS = 100;

const frameIndex = (t: number, fps: number): number => Math.floor(t * fps + 1e-6);

/** Numbers of the frames whose subtitle time is inside [start, end). Pure. */
export const summarize = (s: Sampled, start: number, end: number, fps = 23.976, seekMs: number | null = null, startMs: number | null = null): RunStats => {
  const idx = s.frames.map((_, i) => i).filter((i) => s.frames[i]!.media >= start && s.frames[i]!.media < end);
  const frames = idx.map((i) => s.frames[i]!);
  const gaps = frames.map((f) => f.gap).sort((a, b) => a - b);
  const span = frames.length > 1 ? frames[frames.length - 1]!.at - frames[0]!.at + frames[0]!.gap : 0;
  const par = frames.map((f) => f.parMs).filter((x): x is number => x !== null).sort((a, b) => a - b);
  const first = frames[0], last = frames[frames.length - 1];
  const delta = (k: keyof Frame): number => (first && last ? (last[k] as number) - (first[k] as number) : 0);
  let behindFrames = 0, behindMax = 0;
  for (const f of frames) {
    if (f.parMedia === null) continue;
    const lag = frameIndex(f.videoMedia, fps) - frameIndex(f.parMedia, fps);
    if (lag >= 1) { behindFrames++; behindMax = Math.max(behindMax, (lag * 1000) / fps); }
  }
  const comp = frames.map((f) => f.compositeMs).sort((a, b) => a - b);
  const ready = frames.filter((f) => f.media >= start + 0.5).map((f) => f.readyS);
  const t0 = first ? first.at - first.gap : 0, t1 = last ? last.at : 0;
  const busy = s.loafs.reduce((sum, l) => sum + Math.max(0, Math.min(l.at + l.dur, t1) - Math.max(l.at, t0)), 0);
  const busyPct = s.loafSupported && t1 > t0 ? Math.round((busy / (t1 - t0)) * 100) : null;
  const long = idx.filter((i) => s.frames[i]!.gap > 33.4).sort((a, b) => s.frames[b]!.gap - s.frames[a]!.gap).slice(0, LONG_LISTED)
    .map((i): LongFrame => { const f = s.frames[i]!; return { media: Math.round(f.media * 1000) / 1000, ms: r1(f.gap), ...causesOf(f, i > 0 ? s.frames[i - 1]! : null, s.loafs, s.loafSupported) }; });
  const series: Series = { at: [], frameMs: [], heapMB: [], spriteMB: [] };
  let bucket = -1;
  for (const f of frames) {
    const b = Math.floor(f.at / SERIES_STEP_MS);
    if (b !== bucket) { bucket = b; series.at.push(Math.round(f.at)); series.frameMs.push(f.gap); series.heapMB.push(f.heapMB); series.spriteMB.push(f.spriteMB); } else {
      const k = series.frameMs.length - 1;
      series.frameMs[k] = Math.max(series.frameMs[k]!, f.gap);
    }
  }
  return {
    frames: frames.length,
    fps: span > 0 ? r1((frames.length * 1000) / span) : 0,
    frameMs: { p50: r1(quantile(gaps, 0.5)), p95: r1(quantile(gaps, 0.95)), p99: r1(quantile(gaps, 0.99)), max: r1(gaps[gaps.length - 1] ?? 0) },
    over33: gaps.filter((g) => g > 33.4).length,
    over50: gaps.filter((g) => g > 50).length,
    parMs: { p50: r1(quantile(par, 0.5)), p95: r1(quantile(par, 0.95)), max: r1(par[par.length - 1] ?? 0) },
    behindFrames, behindMaxMs: Math.round(behindMax), seekMs, startMs,
    compositeMs: { p95: r1(quantile(comp, 0.95)), max: r1(comp[comp.length - 1] ?? 0) },
    readyMinS: ready.length ? Math.min(...ready) : null,
    held: delta('held'), stallMs: delta('stallMs'),
    mainBusyPct: busyPct,
    pendingMax: frames.reduce((m, f) => Math.max(m, f.pending), 0),
    missingFrames: frames.filter((f) => f.missing > 0).length,
    built: delta('built'), missed: delta('missed'), stalls: delta('stalls'),
    spriteMBMax: frames.reduce((m, f) => Math.max(m, f.spriteMB), 0),
    heapMB: { start: s.heapStart, end: s.heapEnd, max: s.heapMax },
    droppedVideo: s.droppedVideo,
    detail: {
      domLinesMax: frames.reduce((m, f) => Math.max(m, f.domLines), 0), canvasLinesMax: frames.reduce((m, f) => Math.max(m, f.canvasLines), 0),
      spriteHits: delta('hits'), spriteMisses: delta('misses'), evictions: delta('evictions'), shedFrames: frames.filter((f) => f.shed > 0).length,
      detailDropped: delta('dropped'), fillMpxMax: r1(frames.reduce((m, f) => Math.max(m, f.fillMpx), 0)),
    },
    longFrames: long,
    series,
  };
};

/** Median run of repeated runs by fps (the run whose fps is the median), so one noisy run does not decide. */
export const medianRun = <T extends { stats: RunStats }>(runs: readonly T[]): T => [...runs].sort((a, b) => a.stats.fps - b.stats.fps)[Math.floor((runs.length - 1) / 2)]!;
