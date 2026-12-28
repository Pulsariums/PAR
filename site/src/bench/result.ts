import type { RunStats } from './summary';

export const SCHEMA = 'par-bench/2';

export interface Env { userAgent: string; cores: number | null; memoryGB: number | null; dpr: number; gpu: string | null; softwareGpu: boolean }

export interface RunRecord {
  region: { start: number; end: number };
  variant: string;
  /** 1-based run number; `stats` of the row shown is the median run of the repeats. */
  runs: number;
  stats: RunStats;
  /** fps of every repeat, to see the spread. */
  fpsAll: number[];
}

export interface CompareRecord { region: { start: number; end: number }; t: number; mean: number; over8: number }

export interface BenchResult {
  schema: string;
  par: string;
  at: string;
  env: Env;
  input: { sha: string; events: number; durationS: number; layout: [number, number]; video: { width: number; height: number } | null; virtual?: { width: number; height: number; fps: number } | null; fps: number; fonts: number; missingFonts: string[] };
  settings: { variants: string[]; repeat: number; compareFrames: number; leadS: number };
  rows: RunRecord[];
  libass: CompareRecord[];
  /** Why the libass comparison was left out, when it was. */
  libassSkipped?: string;
}

export const isResult = (v: unknown): v is BenchResult => !!v && typeof v === 'object' && /^par-bench\/[12]$/.test(String((v as { schema?: unknown }).schema));

const key = (r: { region: { start: number; end: number }; variant: string }): string => `${r.region.start}-${r.region.end}-${r.variant}`;

/** The baseline row measured on the same region with the same setting (same file only). */
export const baselineRow = (base: BenchResult | null, cur: BenchResult, row: RunRecord): RunRecord | null =>
  base && base.input.sha === cur.input.sha ? base.rows.find((b) => key(b) === key(row)) ?? null : null;

export const meanDiff = (res: BenchResult, region: { start: number; end: number }): { mean: number; over8: number } | null => {
  const xs = res.libass.filter((c) => c.region.start === region.start && c.region.end === region.end);
  if (!xs.length) return null;
  const avg = (f: (c: CompareRecord) => number): number => Math.round((xs.reduce((s, c) => s + f(c), 0) / xs.length) * 1000) / 1000;
  return { mean: avg((c) => c.mean), over8: avg((c) => c.over8) };
};

const sec = (n: number): string => (Math.round(n * 10) / 10).toString();

/** A short plain-text summary (for pasting into a chat): one line per row, the longest frames under it. */
export const summaryText = (res: BenchResult, base: BenchResult | null): string => {
  const out = [`PAR ${res.par} · ${res.env.gpu ?? 'GPU ?'}${res.env.softwareGpu ? ' (software)' : ''} · ${res.input.events} lines · ${res.input.video ? 'video' : `virtual ${res.input.fps} fps`}`];
  if (base && base.input.sha === res.input.sha) out.push(`baseline: PAR ${base.par} ${base.at}`);
  for (const row of res.rows) {
    const s = row.stats, b = baselineRow(base, res, row)?.stats;
    const d = (v: number, w: number | undefined): string => (w === undefined ? '' : ` (${v - w >= 0 ? '+' : ''}${Math.round((v - w) * 10) / 10})`);
    const lib = row.variant === res.settings.variants[0] ? meanDiff(res, row.region) : null;
    out.push(`${sec(row.region.start)}-${sec(row.region.end)} s [${row.variant}] fps ${s.fps}${d(s.fps, b?.fps)} · p50/p95/p99 ${s.frameMs.p50}/${s.frameMs.p95}/${s.frameMs.p99} ms · >33 ${s.over33}${d(s.over33, b?.over33)} · >50 ${s.over50}${d(s.over50, b?.over50)} · PAR p95 ${s.parMs.p95} ms · behind ${s.behindFrames} frames (max ${s.behindMaxMs} ms) · seek ${s.seekMs ?? '?'} ms · start ${s.startMs ?? '?'} ms · sprite draw p95 ${s.compositeMs.p95} ms · thread busy ${s.mainBusyPct ?? '?'}% · pending max ${s.pendingMax} · built ${s.built} · heap ${s.heapMB.max ?? '?'} MB · sprites ${s.spriteMBMax} MB${lib ? ` · libass ${lib.mean}/255, ${lib.over8}% >8` : ''}${row.fpsAll.length > 1 ? ` · runs ${row.fpsAll.join('/')}` : ''}`);
    for (const f of s.longFrames.slice(0, 3)) out.push(`  ${sec(f.media)} s ${f.ms} ms: ${f.causes.map((c) => `${c.kind}${c.ms !== undefined ? ` ${c.ms} ms` : ''}${c.mb !== undefined ? ` -${c.mb} MB` : ''}${c.count !== undefined ? ` ${c.count}` : ''}${c.detail ? ` (${c.detail})` : ''}`).join(', ') || 'unknown'}${f.top[0] ? ` [${f.top[0].name}]` : ''}`);
  }
  if (res.libassSkipped) out.push(`libass: ${res.libassSkipped}`);
  return out.join('\n');
};
