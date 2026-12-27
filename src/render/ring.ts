import { cssColor } from './color';

const r2 = (n: number): number => Math.round(n * 100) / 100;

/** Largest distance (device px) between the drawn contour and a true ellipse. */
const TOLERANCE = 0.15;
/** Rings are at most this part of the font size apart, so thin strokes leave no gap between glyph and outer ring. */
const RING_STEP = 0.05;
const MAX_RINGS = 6;

/** Offsets (layout px) at which copies of a glyph add up to the glyph grown by `bx` / `by` with round joins, like libass' stroker. */
export const ringOffsets = (bx: number, by: number, fontSize: number, devScale: number): Array<[number, number]> => {
  const r = Math.max(bx, by);
  if (r <= 0) return [];
  const rings = Math.min(MAX_RINGS, Math.max(1, Math.ceil(r / Math.max(1e-3, fontSize * RING_STEP))));
  const out: Array<[number, number]> = [];
  for (let k = rings; k > 0; k--) {
    const f = k / rings;
    const dev = Math.max(0.5, r * f * devScale);
    const n = Math.min(48, Math.max(8, Math.ceil(Math.PI / Math.acos(1 - Math.min(1, TOLERANCE / dev)))));
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      out.push([r2(Math.cos(a) * bx * f), r2(Math.sin(a) * by * f)]);
    }
  }
  return out;
};

/** `text-shadow` layers of a grown glyph moved by (`dx`, `dy`). The colour must be opaque: the copies overlap. */
export const ringShadow = (offsets: ReadonlyArray<[number, number]>, color: string, dx = 0, dy = 0): string[] =>
  [[0, 0] as [number, number], ...offsets].map(([x, y]) => `${r2(x + dx)}px ${r2(y + dy)}px 0 ${color}`);

export const opaque = (bgr: number): string => cssColor(bgr, 0);

