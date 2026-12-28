import type { Frame, Loaf, Sampled } from './sampler';

export interface LongFrame {
  /** Subtitle time (s) and how long the frame took (ms). */
  media: number;
  ms: number;
  /** Where the time went: page-thread script, style + layout, or nothing on the page thread (GPU / raster / worker). */
  cause: 'script' | 'layout' | 'off-main' | 'unknown';
  causeMs: number;
  top: Array<{ name: string; ms: number }>;
}

export interface RunStats {
  frames: number;
  fps: number;
  frameMs: { p50: number; p95: number; p99: number; max: number };
  over33: number;
  over50: number;
  parMs: { p50: number; p95: number; max: number };
  pendingMax: number;
  built: number;
  missed: number;
  stalls: number;
  spriteMBMax: number;
  heapMB: { start: number | null; end: number | null; max: number | null };
  droppedVideo: number | null;
  longFrames: LongFrame[];
}

export const quantile = (sorted: readonly number[], q: number): number => {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i]!;
};

const r1 = (n: number): number => Math.round(n * 10) / 10;

/** The cause of one long frame from the long animation frames it overlaps. */
export const causeOf = (f: Frame, loafs: readonly Loaf[], supported: boolean): Pick<LongFrame, 'cause' | 'causeMs' | 'top'> => {
  if (!supported) return { cause: 'unknown', causeMs: 0, top: [] };
  const from = f.at - f.gap;
  const hits = loafs.filter((l) => l.at < f.at && l.at + l.dur > from);
  if (!hits.length) return { cause: 'off-main', causeMs: 0, top: [] };
  const script = hits.reduce((s, l) => s + l.scriptMs, 0);
  const layout = hits.reduce((s, l) => s + l.layoutMs, 0);
  const top = hits.flatMap((l) => l.top).sort((a, b) => b.ms - a.ms).slice(0, 3);
  return script >= layout ? { cause: 'script', causeMs: Math.round(script), top } : { cause: 'layout', causeMs: Math.round(layout), top };
};

const LONG_LISTED = 8;

/** Numbers of the frames whose subtitle time is inside [start, end). Pure. */
export const summarize = (s: Sampled, start: number, end: number): RunStats => {
  const frames = s.frames.filter((f) => f.media >= start && f.media < end);
  const gaps = frames.map((f) => f.gap).sort((a, b) => a - b);
  const span = frames.length > 1 ? frames[frames.length - 1]!.at - frames[0]!.at + frames[0]!.gap : 0;
  const par = frames.map((f) => f.parMs).filter((x): x is number => x !== null).sort((a, b) => a - b);
  const first = frames[0], last = frames[frames.length - 1];
  const long = [...frames].sort((a, b) => b.gap - a.gap).filter((f) => f.gap > 33.4).slice(0, LONG_LISTED)
    .map((f): LongFrame => ({ media: Math.round(f.media * 1000) / 1000, ms: r1(f.gap), ...causeOf(f, s.loafs, s.loafSupported) }));
  return {
    frames: frames.length,
    fps: span > 0 ? r1((frames.length * 1000) / span) : 0,
    frameMs: { p50: r1(quantile(gaps, 0.5)), p95: r1(quantile(gaps, 0.95)), p99: r1(quantile(gaps, 0.99)), max: r1(gaps[gaps.length - 1] ?? 0) },
    over33: gaps.filter((g) => g > 33.4).length,
    over50: gaps.filter((g) => g > 50).length,
    parMs: { p50: r1(quantile(par, 0.5)), p95: r1(quantile(par, 0.95)), max: r1(par[par.length - 1] ?? 0) },
    pendingMax: frames.reduce((m, f) => Math.max(m, f.pending), 0),
    built: first && last ? last.built - first.built : 0,
    missed: first && last ? last.missed - first.missed : 0,
    stalls: first && last ? last.stalls - first.stalls : 0,
    spriteMBMax: frames.reduce((m, f) => Math.max(m, f.spriteMB), 0),
    heapMB: { start: s.heapStart, end: s.heapEnd, max: s.heapMax },
    droppedVideo: s.droppedVideo,
    longFrames: long,
  };
};

/** Median run of repeated runs by fps (the run whose fps is the median), so one noisy run does not decide. */
export const medianRun = <T extends { stats: RunStats }>(runs: readonly T[]): T => [...runs].sort((a, b) => a.stats.fps - b.stats.fps)[Math.floor((runs.length - 1) / 2)]!;
