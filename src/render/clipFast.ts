import { MAX_DRAWING_COORD, MAX_DRAWING_POINTS, rectOfDrawing } from '../parser/DrawingParser';
import type { DrawCommand } from '../types/script';

const f = (n: number): string => String(Math.round(n * 1000) / 1000);
const clamp = (v: number): number => (Number.isNaN(v) ? 0 : Math.max(-MAX_DRAWING_COORD, Math.min(MAX_DRAWING_COORD, v)));

/**
 * A vector clip made of `m` / `n` / `l` / `b` only, straight from its text to what `parseDrawing` + `drawingToPath` +
 * `drawingBounds` + `rectOfDrawing` give, without a command object, a point pair or a string per number. The frame-by-frame clips of
 * the Yomi no Tsugai 15 opening are 3651 lines and 4.7 MB of drawing text in half a minute, and parsing them was a fifth of all it
 * allocated (sampled allocation profile, 2026-12-30). Null when the drawing has a spline (`s`, `p`, `c`): the general path takes it.
 */
export const fastClip = (text: string, scale: number): { d: string; bbox: [number, number, number, number] | null; rect: [number, number, number, number] | null } | null => {
  const k = scale > 1 ? Math.pow(2, scale - 1) : 1;
  const n = text.length;
  let i = 0, letter = 0, value = 0;
  const next = (): boolean => {
    while (i < n) {
      const c = text.charCodeAt(i);
      if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90)) { letter = c | 32; i++; return true; }
      let j = i;
      if (c === 43 || c === 45) j++;
      const d0 = j;
      let int = 0;
      while (j < n) { const d = text.charCodeAt(j) - 48; if (d < 0 || d > 9) break; int = int * 10 + d; j++; }
      let ok = j > d0, plain = ok;
      if (j < n && text.charCodeAt(j) === 46) {
        let q = j + 1;
        while (q < n) { const d = text.charCodeAt(q) - 48; if (d < 0 || d > 9) break; q++; }
        if (ok || q > j + 1) { ok = true; j = q; plain = false; }
      }
      if (!ok) { i++; continue; }
      if (j < n && (text.charCodeAt(j) | 32) === 101) {
        let q = j + 1;
        if (q < n && (text.charCodeAt(q) === 43 || text.charCodeAt(q) === 45)) q++;
        const e0 = q;
        while (q < n) { const d = text.charCodeAt(q) - 48; if (d < 0 || d > 9) break; q++; }
        if (q > e0) { j = q; plain = false; }
      }
      // Whole numbers below 2^53 are exact digit by digit; anything else is read as `Number` reads it.
      value = plain && j - d0 < 16 ? clamp(c === 45 ? -int : int) : clamp(Number(text.slice(i, j)));
      letter = 0; i = j;
      return true;
    }
    return false;
  };
  const parts: string[] = [];
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  const first: Array<[number, number]> = [];
  let simple = true, cmds = 0, points = 0;
  const p = (x: number, y: number): string => {
    if (x < x1) x1 = x; if (y < y1) y1 = y; if (x > x2) x2 = x; if (y > y2) y2 = y;
    return `${f(x / k)} ${f(y / k)}`;
  };
  const nums: number[] = [];
  let has = next();
  while (has && points < MAX_DRAWING_POINTS) {
    const t = letter;
    has = next();
    if (t === 0) continue;
    if (t === 115 || t === 112 || t === 99) return null;
    if (t !== 109 && t !== 110 && t !== 108 && t !== 98) continue;
    nums.length = 0;
    while (has && letter === 0 && nums.length < 2 * (MAX_DRAWING_POINTS - points)) { nums.push(value); has = next(); }
    const pairs = nums.length >> 1;
    points += pairs;
    if (t === 98) {
      for (let q = 0; q + 3 <= pairs; q += 3) {
        const o = q * 2;
        parts.push(`C ${p(nums[o], nums[o + 1])} ${p(nums[o + 2], nums[o + 3])} ${p(nums[o + 4], nums[o + 5])}`);
        simple = false; cmds++;
      }
      continue;
    }
    for (let q = 0; q < pairs; q++) {
      const x = nums[2 * q], y = nums[2 * q + 1];
      if (t === 108) parts.push(`L ${p(x, y)}`);
      else { if (t === 109 && parts.length) parts.push('Z'); parts.push(`M ${p(x, y)}`); }
      if (cmds === 0 ? t !== 109 : t !== 108) simple = false;
      if (simple && first.length < 6) first.push([x, y]);
      cmds++;
    }
  }
  if (parts.length && !parts[0].startsWith('M')) parts.unshift('M 0 0');
  if (parts.length && parts[parts.length - 1] !== 'Z') parts.push('Z');
  let rect: [number, number, number, number] | null = null;
  if (simple && (cmds === 4 || cmds === 5)) rect = rectOfDrawing(first.map((pt, q): DrawCommand => ({ cmd: q === 0 ? 'm' : 'l', pts: [pt] })));
  return { d: parts.join(' '), bbox: x1 === Infinity ? null : [x1, y1, x2, y2], rect };
};
