import type { SecondRow } from '../../../src/analyze';

export interface Region { start: number; end: number; peak: number; buildMs: number; manual: boolean }

/** Seconds between heavy seconds that still belong to one region, padding before a region, shortest region, most regions listed. */
const GAP = 4;
const LEAD = 1;
const MIN_LEN = 4;
const MAX_REGIONS = 8;

/**
 * Heavy regions from the analyzer's per-second rows: a second is heavy when many lines are visible at once (a third of the file's
 * peak, at least 12) or when its new sprites cost a lot to build (30 ms or 40 new sprites). Heavy seconds closer than GAP merge;
 * regions are ranked by the build work and lines they hold. Pure: the same rows always give the same regions.
 */
export const heavyRegions = (rows: readonly SecondRow[], duration: number): Region[] => {
  const peak = rows.reduce((m, r) => Math.max(m, r.visible), 0);
  const lineBar = Math.max(12, Math.round(peak / 3));
  const heavy = rows.filter((r) => r.visible >= lineBar || r.buildMs >= 30 || r.newKeys >= 40).map((r) => r.s).sort((a, b) => a - b);
  const spans: Array<[number, number]> = [];
  for (const s of heavy) {
    const last = spans[spans.length - 1];
    if (last && s - last[1] <= GAP) last[1] = s + 1; else spans.push([s, s + 1]);
  }
  const bySecond = new Map(rows.map((r) => [r.s, r]));
  const out = spans.map(([a, b]): Region & { weight: number } => {
    let pk = 0, build = 0, lines = 0;
    for (let s = a; s < b; s++) { const r = bySecond.get(s); if (r) { pk = Math.max(pk, r.visible); build += r.buildMs; lines += r.visible; } }
    let start = Math.max(0, a - LEAD), end = Math.min(duration || b, b);
    if (end - start < MIN_LEN) end = Math.min(duration || start + MIN_LEN, start + MIN_LEN);
    return { start, end, peak: pk, buildMs: Math.round(build), manual: false, weight: build + lines };
  });
  return out.sort((x, y) => y.weight - x.weight).slice(0, MAX_REGIONS).sort((x, y) => x.start - y.start).map(({ weight: _w, ...r }) => r);
};

/** "75", "1:15", "1:15.5", "0:01:15" -> seconds (NaN when unreadable). */
export const parseTime = (s: string): number => {
  const parts = s.trim().split(':').map(Number);
  if (!parts.length || parts.some((p) => !Number.isFinite(p) || p < 0)) return NaN;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
};

/** Seconds -> "m:ss" or "h:mm:ss" (tenths when not whole). */
export const fmtTime = (t: number): string => {
  const whole = Math.abs(t - Math.round(t)) < 0.05;
  const s = whole ? Math.round(t) : Math.round(t * 10) / 10;
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60;
  const ss = (whole ? String(Math.round(sec)) : sec.toFixed(1)).padStart(whole ? 2 : 4, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

/** Region list in the URL form: "15-88,1330-1391" (seconds or m:ss). */
export const parseRanges = (s: string): Region[] => s.split(',').map((p) => p.split('-').map(parseTime))
  .filter((p) => p.length === 2 && p[0]! < p[1]!).map(([a, b]) => ({ start: a!, end: b!, peak: 0, buildMs: 0, manual: true }));
