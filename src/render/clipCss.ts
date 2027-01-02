import { drawingBounds, parseDrawing, rectOfDrawing } from '../parser/DrawingParser';
import type { ClipSpec } from '../types/script';

import { fastClip } from './clipFast';
import { drawingToPath } from './drawingPath';

const FAR = 1e6;
const OUTER = `M ${-FAR} ${-FAR} H ${FAR} V ${FAR} H ${-FAR} Z`;
const f = (n: number) => String(Math.round(n * 1000) / 1000);

/** SVG path data of a clip region in layout coordinates, and its fill rule (inverse clips are an even-odd hole in a huge rectangle). */
export interface ClipShape {
  d: string;
  evenodd: boolean;
  /** Set for a plain (non-inverse) rect clip: canvas clips with `rect()`, far cheaper than a path. */
  rect?: [number, number, number, number];
  /** Bounding box of a non-inverse vector clip (layout units): lets the canvas bake the clip into a small sprite. */
  bbox?: [number, number, number, number];
}

const EMPTY: ClipShape = { d: 'M 0 0 Z', evenodd: false };

const memo = new WeakMap<ClipSpec, ClipShape | null>();

/** Path of exact convex quads (8 coordinates each, any winding normalized to positive so nonzero fill is the union). */
const quadsPath = (q: ArrayLike<number>): string => {
  let d = '';
  for (let i = 0; i + 7 < q.length; i += 8) {
    let area = 0;
    for (let j = 0; j < 4; j++) {
      const k = (j + 1) & 3;
      area += q[i + j * 2] * q[i + k * 2 + 1] - q[i + k * 2] * q[i + j * 2 + 1];
    }
    d += area >= 0
      ? `M ${f(q[i])} ${f(q[i + 1])} L ${f(q[i + 2])} ${f(q[i + 3])} L ${f(q[i + 4])} ${f(q[i + 5])} L ${f(q[i + 6])} ${f(q[i + 7])} Z `
      : `M ${f(q[i])} ${f(q[i + 1])} L ${f(q[i + 6])} ${f(q[i + 7])} L ${f(q[i + 4])} ${f(q[i + 5])} L ${f(q[i + 2])} ${f(q[i + 3])} Z `;
  }
  return d.trimEnd();
};

/** `\clip` / `\iclip` => region (null = no clipping). Shared by the CSS and the canvas renderers; a spec's shape is computed once. */
export const clipShape = (clip: ClipSpec | undefined): ClipShape | null => {
  if (!clip) return null;
  if (memo.has(clip)) return memo.get(clip)!;
  const s = computeShape(clip);
  memo.set(clip, s);
  return s;
};

const computeShape = (clip: ClipSpec): ClipShape | null => {
  let inner: string;
  let bbox: [number, number, number, number] | undefined;
  let boxRect: [number, number, number, number] | undefined;
  if (clip.rect) {
    let [x1, y1, x2, y2] = clip.rect;
    // libass does not reorder the corners: an empty rect hides everything (`\clip`) or nothing (`\iclip`).
    if (x2 <= x1 || y2 <= y1) return clip.inverse ? null : EMPTY;
    // When a rectangular clip is narrow (x2 - x1 <= 1.05), apply a subtle subpixel bleed
    // so adjacent 1-pixel vertical strip slices overlap slightly in browser subpixel space.
    // This eliminates the transparent/black gaps (comb artifact) under 3D transforms (\frx, \fry).
    if (x2 - x1 <= 1.05) {
      x1 -= 0.25;
      x2 += 0.25;
    }
    boxRect = [x1, y1, x2, y2];
    inner = `M ${f(x1)} ${f(y1)} H ${f(x2)} V ${f(y2)} H ${f(x1)} Z`;
  } else if (clip.path) {
    if (!clip.path) return clip.inverse ? null : EMPTY;
    if (clip.inverse) return { d: `${OUTER} ${clip.path}`, evenodd: true };
    return { d: clip.path, evenodd: false };
  } else if (clip.quads) {
    if (!clip.quads.length) return clip.inverse ? null : EMPTY;
    const d = quadsPath(clip.quads);
    if (clip.inverse) return { d: `${OUTER} ${d}`, evenodd: true };
    return { d, evenodd: false };
  } else if (clip.drawing) {
    // m / n / l / b drawings (every clip of a typeset opening) go straight from text to path, allocating a fraction of the general parse.
    const fast = fastClip(clip.drawing, clip.scale ?? 1);
    if (fast) {
      if (!fast.d) return clip.inverse ? null : EMPTY;
      if (clip.inverse) return { d: `${OUTER} ${fast.d}`, evenodd: true };
      const k = (clip.scale ?? 1) > 1 ? Math.pow(2, (clip.scale ?? 1) - 1) : 1;
      const sc = (b: [number, number, number, number]): [number, number, number, number] => [b[0] / k, b[1] / k, b[2] / k, b[3] / k];
      return fast.rect ? { d: fast.d, evenodd: false, rect: sc(fast.rect) } : { d: fast.d, evenodd: false, bbox: fast.bbox ? sc(fast.bbox) : undefined };
    }
    const cmds = parseDrawing(clip.drawing);
    inner = drawingToPath(cmds, clip.scale ?? 1);
    const b = drawingBounds(cmds);
    const k = (clip.scale ?? 1) > 1 ? Math.pow(2, (clip.scale ?? 1) - 1) : 1;
    if (b) bbox = [b[0] / k, b[1] / k, b[2] / k, b[3] / k];
    const r = rectOfDrawing(cmds);
    if (r) boxRect = [r[0] / k, r[1] / k, r[2] / k, r[3] / k];
    if (!inner) return clip.inverse ? null : EMPTY;
    if (!inner.endsWith('Z')) inner += ' Z';
  } else return null;
  if (clip.inverse) return { d: `${OUTER} ${inner}`, evenodd: true };
  if (clip.rect) return { d: inner, evenodd: false, rect: boxRect ?? clip.rect };
  // A rectangle drawn as a vector clip clips like a rect (the canvas applies `rect()`, far cheaper than a path).
  return boxRect ? { d: inner, evenodd: false, rect: boxRect } : { d: inner, evenodd: false, bbox };
};

/** The shape as CSS `clip-path` (applied to an element whose origin is the layout origin). */
export const clipPathCss = (clip: ClipSpec | undefined): string => {
  const s = clipShape(clip);
  if (!s) return 'none';
  return s.evenodd ? `path(evenodd, "${s.d}")` : `path("${s.d}")`;
};
