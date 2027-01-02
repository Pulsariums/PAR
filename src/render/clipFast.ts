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
/**
 * Fast rectangle extraction for simple vector clips: `m` followed by `l` points (4 points, or 5 with a closing
 * point), whose consecutive edges alternate horizontal/vertical within the same tolerance as
 * `parseDrawing` + `extractRectFromDrawing` (0.2 layout units; a clip is evaluated in script/layout coordinates
 * before any line transform, so the tolerance is scale/transform independent). Returns the layout-space
 * `[minX, minY, maxX, maxY]` rect (clip `scale` applied), or null for splines, curves, extra contours or shapes
 * that are not axis-ish rectangles. No temporary command/point arrays or per-number strings.
 */
export const fastClipRect = (text: string, scale = 1): [number, number, number, number] | null => {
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
      value = plain && j - d0 < 16 ? clamp(c === 45 ? -int : int) : clamp(Number(text.slice(i, j)));
      letter = 0; i = j;
      return true;
    }
    return false;
  };

  let x0 = 0, y0 = 0, x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0, x4 = 0, y4 = 0;
  let pts = 0, valid = true;
  const add = (x: number, y: number): void => {
    if (pts === 0) { x0 = x; y0 = y; }
    else if (pts === 1) { x1 = x; y1 = y; }
    else if (pts === 2) { x2 = x; y2 = y; }
    else if (pts === 3) { x3 = x; y3 = y; }
    else if (pts === 4) { x4 = x; y4 = y; }
    else { valid = false; return; }
    pts++;
  };

  let has = next();
  while (has && valid) {
    const t = letter;
    has = next();
    if (t === 0) continue;
    if (t === 99) { valid = false; break; } // 'c'
    if (t !== 109 && t !== 110 && t !== 108 && t !== 98 && t !== 115 && t !== 112) continue; // unknown letters are skipped like parseDrawing
    if (t === 109 || t === 108) {
      let pending: number | null = null;
      while (has && letter === 0) {
        const v = value;
        has = next();
        if (pending === null) { pending = v; continue; }
        if (t === 109) {
          if (pts === 0) add(pending, v);
          else valid = false; // a second moveto is not one rectangle
        } else {
          if (pts > 0) add(pending, v);
          else valid = false; // a lineto before the initial moveto
        }
        pending = null;
        if (!valid) break;
      }
      continue;
    }
    // n, p, s, b: any emitted command makes the drawing not a plain rectangle; count pairs exactly like parseDrawing.
    let nums = 0;
    while (has && letter === 0) { nums++; has = next(); }
    const pairs = nums >> 1;
    if (t === 110 || t === 112) { if (pairs >= 1) valid = false; }
    else if (t === 98) { if (pairs >= 3) valid = false; }
    else if (pairs >= 3) valid = false; // s
  }
  if (!valid || pts < 4 || pts > 5) return null;

  const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.2;
  if (pts === 5) {
    if (!near(x4, x0) || !near(y4, y0)) return null;
    pts = 4;
  }
  if (pts !== 4) return null;
  const h01 = near(y0, y1), v12 = near(x1, x2), h23 = near(y2, y3), v30 = near(x3, x0);
  const v01 = near(x0, x1), h12 = near(y1, y2), v23 = near(x2, x3), h30 = near(y3, y0);
  if (!((h01 && v12 && h23 && v30) || (v01 && h12 && v23 && h30))) return null;
  const minX = Math.min(x0, x1, x2, x3);
  const minY = Math.min(y0, y1, y2, y3);
  const maxX = Math.max(x0, x1, x2, x3);
  const maxY = Math.max(y0, y1, y2, y3);
  return [minX / k, minY / k, maxX / k, maxY / k];
};

/**
 * Exact four-corner quad of a simple `m` + 3/4 `l` vector clip (closing point allowed when it equals the first point exactly),
 * in layout coordinates. No tolerance: a slanted strip keeps its real vertices instead of being widened to its bounding box.
 * Returns the four points in source order `[x0,y0,x1,y1,x2,y2,x3,y3]`, or null for splines, curves, extra contours or shapes
 * that are not simple convex quadrilaterals.
 */
export const fastClipQuad = (text: string, scale = 1): number[] | null => {
  const k = scale > 1 ? Math.pow(2, scale - 1) : 1;
  const n = text.length;
  let i = 0, letter = 0, value = 0;
  const next = (): boolean => {
    while (i < n) {
      const c = text.charCodeAt(i);
      const lc = c | 32;
      if (lc >= 97 && lc <= 122) { letter = lc; i++; return true; }
      let j = i, neg = false;
      if (c === 43 || c === 45) { neg = c === 45; j++; }
      const d0 = j;
      let int = 0;
      while (j < n) { const d = text.charCodeAt(j) - 48; if (d < 0 || d > 9) break; int = int * 10 + d; j++; }
      const hasInt = j > d0;
      let frac = 0, div = 1, hasFrac = false;
      if (j < n && text.charCodeAt(j) === 46) {
        const q0 = ++j;
        while (j < n) { const d = text.charCodeAt(j) - 48; if (d < 0 || d > 9) break; frac = frac * 10 + d; div *= 10; j++; }
        hasFrac = j > q0;
      }
      if (!hasInt && !hasFrac) { i++; continue; }
      let hasExp = false;
      if (j < n && (text.charCodeAt(j) | 32) === 101) {
        let q = j + 1;
        if (q < n && (text.charCodeAt(q) === 43 || text.charCodeAt(q) === 45)) q++;
        const e0 = q;
        while (q < n) { const d = text.charCodeAt(q) - 48; if (d < 0 || d > 9) break; q++; }
        if (q > e0) { hasExp = true; j = q; }
      }
      if (hasExp) { value = clamp(Number(text.slice(i, j))); }
      else { const v = int + frac / div; value = clamp(neg ? -v : v); }
      letter = 0; i = j;
      return true;
    }
    return false;
  };
  const pts: number[] = [];
  let has = next();
  let sawM = false;
  while (has && pts.length <= 8) {
    const t = letter;
    has = next();
    if (t === 0) continue;
    if (t === 99) return null; // c
    if (t !== 109 && t !== 108) {
      // A non-moveto/lineto emitted point makes this anything but one plain quad; bare letters are ignored like parseDrawing.
      let nums = 0;
      while (has && letter === 0) { nums++; has = next(); }
      if (nums >= 2) return null;
      continue;
    }
    let pending: number | null = null;
    while (has && letter === 0) {
      const v = value;
      has = next();
      if (pending === null) { pending = v; continue; }
      if (t === 109) {
        if (sawM) return null;
        sawM = true;
        pts.push(pending, v);
      } else {
        if (!sawM) return null;
        pts.push(pending, v);
      }
      pending = null;
      if (pts.length > 10) return null;
    }
  }
  if (!sawM) return null;
  if (pts.length === 10) {
    if (pts[8] !== pts[0] || pts[9] !== pts[1]) return null;
    pts.length = 8;
  }
  if (pts.length !== 8) return null;
  // Reject self-intersecting/non-convex polygons: all consecutive cross products must have the same strict sign.
  let sign = 0;
  for (let q = 0; q < 4; q++) {
    const a = q * 2;
    const b = ((q + 1) & 3) * 2;
    const c = ((q + 2) & 3) * 2;
    const cross = (pts[b] - pts[a]) * (pts[c + 1] - pts[b + 1]) - (pts[b + 1] - pts[a + 1]) * (pts[c] - pts[b]);
    if (cross === 0) return null;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return null;
  }
  for (let q = 0; q < 8; q += 2) { pts[q] /= k; pts[q + 1] /= k; }
  return pts;
};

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
