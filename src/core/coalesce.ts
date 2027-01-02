import { evalStates, firstStateInto, stateAtZeroInto, type PreparedLine } from '../anim/Prepared';
import { lineMemo } from '../anim/lineMemo';
import type { TextState } from '../anim/State';
import { fastClipQuad } from '../render/clipFast';
import type { AssEvent, AssStyle, ClipSpec, DrawCommand } from '../types/script';

import { msOf } from './time';

/**
 * Thickest clip still treated as a strip in `coalesceStripLines`. This is a performance gate only: geometry is never
 * widened to a bounding box. Slanted strips keep their exact four vertices and are merged as a multi-contour mask.
 */
const STRIP_MAX_THICKNESS = 1.15;

interface StripClip {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  isVertical: boolean;
  /** Exact four vertices in layout coordinates, in source order (8 numbers: x0,y0,...). */
  quad: number[];
  /** True only for an exact axis-aligned rectangle; only these may merge into one plain rect clip. */
  axisRect: boolean;
}

const isAxisRectQuad = (q: readonly number[]): boolean => {
  // q is four vertices in order. Axis-aligned rectangle: alternating horizontal/vertical edges exactly.
  const near = (a: number, b: number): boolean => a === b;
  return (near(q[1], q[3]) && near(q[5], q[7]) && near(q[2], q[4]) && near(q[6], q[0]))
    || (near(q[0], q[2]) && near(q[4], q[6]) && near(q[3], q[5]) && near(q[7], q[1]));
};

const rectQuad = (x1: number, y1: number, x2: number, y2: number): number[] => [
  x1, y1, x2, y1, x2, y2, x1, y2,
];

const clipGeometry = new WeakMap<ClipSpec, StripClip | null>();

/** Geometry of one clip spec (independent of the event): cached by object so a clip shared by duplicate events parses once. */
function clipStripGeometry(clip: ClipSpec): StripClip | null {
  const cached = clipGeometry.get(clip);
  if (cached !== undefined) return cached;
  let out: StripClip | null = null;
  if (clip.rect) {
    const [rx1, ry1, rx2, ry2] = clip.rect;
    const x1 = Math.min(rx1, rx2);
    const y1 = Math.min(ry1, ry2);
    const x2 = Math.max(rx1, rx2);
    const y2 = Math.max(ry1, ry2);
    const w = x2 - x1;
    const h = y2 - y1;
    if (w > 0 && h > 0 && (w <= STRIP_MAX_THICKNESS || h <= STRIP_MAX_THICKNESS)) {
      out = { x1, y1, x2, y2, isVertical: w <= h, quad: rectQuad(x1, y1, x2, y2), axisRect: true };
    }
  } else if (clip.drawing) {
    const quad = fastClipQuad(clip.drawing, clip.scale ?? 1);
    if (quad) {
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (let i = 0; i < 8; i += 2) {
        if (quad[i] < x1) x1 = quad[i];
        if (quad[i] > x2) x2 = quad[i];
        if (quad[i + 1] < y1) y1 = quad[i + 1];
        if (quad[i + 1] > y2) y2 = quad[i + 1];
      }
      const w = x2 - x1;
      const h = y2 - y1;
      if (w > 0 && h > 0 && (w <= STRIP_MAX_THICKNESS || h <= STRIP_MAX_THICKNESS)) {
        out = { x1, y1, x2, y2, isVertical: w <= h, quad, axisRect: isAxisRectQuad(quad) };
      }
    }
  }
  clipGeometry.set(clip, out);
  return out;
}

function extractStripClip(line: PreparedLine): StripClip | null {
  if (line.event.id.startsWith('coalesced:')) return null;
  if (line.animated || line.hasTransitions || line.clipTransitions.length > 0) return null;

  const lt = line.event.lineTags;
  // Libass applies a rect clip and a vector clip together; coalescing keeps exactly one, so mixed lines are not candidates.
  if (lt.clip && lt.vclip) return null;
  const clip = lt.clip ?? lt.vclip;
  if (!clip || clip.inverse) return null;
  return clipStripGeometry(clip);
}

function getStripClip(line: PreparedLine): StripClip | null {
  const memo = lineMemo(line);
  if (memo.strip !== undefined) return memo.strip as StripClip | null;
  const clip = extractStripClip(line);
  memo.strip = clip;
  return clip;
}

const opaqueState = {} as TextState;
/** True when every layer the line can actually paint is fully opaque (fill, and border/shadow only when they have thickness). */
const opaqueStateOK = (s: TextState): boolean => {
  if (s.a1 !== 0) return false;
  if ((s.xbord !== 0 || s.ybord !== 0) && s.a3 !== 0) return false;
  if ((s.xshad !== 0 || s.yshad !== 0) && s.a4 !== 0) return false;
  return true;
};
const isOpaqueLine = (line: PreparedLine, styles: Map<string, AssStyle>): boolean => {
  const frags = line.event.fragments;
  if (frags.length === 1) return opaqueStateOK(line.zeroState ?? stateAtZeroInto(line, styles, opaqueState));
  const states = evalStates(line, 0, styles);
  for (let i = 0; i < states.length; i++) if (!opaqueStateOK(states[i])) return false;
  return true;
};

/** Scratch state for `getVisualKey`'s single-fragment path (used synchronously, never retained). */
const keyState = {} as TextState;
const stateKey = (s: TextState): string =>
  `${s.style.name}|${s.c1},${s.c2},${s.c3},${s.c4}|${s.a1},${s.a2},${s.a3},${s.a4}|` +
  `${Math.round(s.frx * 100) / 100},${Math.round(s.fry * 100) / 100},${Math.round(s.frz * 100) / 100}|` +
  `${Math.round(s.fscx * 100) / 100},${Math.round(s.fscy * 100) / 100}|` +
  `${Math.round(s.fax * 1000) / 1000},${Math.round(s.fay * 1000) / 1000}|` +
  `${s.fn},${s.fs},${s.b ? 1 : 0},${s.i ? 1 : 0},${s.u ? 1 : 0},${s.s ? 1 : 0},` +
  `${Math.round(s.fsp * 100) / 100}|${s.xshad},${s.yshad}|${s.blur},${s.be},${s.pbo};`;

const drawingString = (d: readonly DrawCommand[] | undefined): string => {
  if (!d) return '';
  let out = '';
  for (let i = 0; i < d.length; i++) {
    const c = d[i];
    out += c.cmd;
    for (let j = 0; j < c.pts.length; j++) out += `${c.pts[j][0]},${c.pts[j][1]};`;
  }
  return out;
};

function getVisualKey(line: PreparedLine, styles: Map<string, AssStyle>): string {
  let key = lineMemo(line).visualKey;
  if (key !== undefined) return key;

  const lt = line.event.lineTags;
  const p = lt.pos ? `${Math.round(lt.pos[0] * 10) / 10},${Math.round(lt.pos[1] * 10) / 10}` : '';
  const org = lt.org ? `${Math.round(lt.org[0] * 10) / 10},${Math.round(lt.org[1] * 10) / 10}` : '';
  const move = lt.move ? lt.move.join(',') : '';
  const fad = lt.fad ? lt.fad.join(',') : '';
  const fade = lt.fade ? lt.fade.join(',') : '';

  const timing = `${msOf(line.event.start)}_${msOf(line.event.end)}`;

  let fragsStr = '';
  for (let i = 0; i < line.event.fragments.length; i++) {
    const f = line.event.fragments[i];
    fragsStr += `${f.drawingScale}|${f.text}|${drawingString(f.drawing)};`;
  }

  // One-fragment lines (the common case, and every strip of a frame-by-frame drawing) take the allocation-free
  // first-state path; multi-fragment lines keep evalStates so the key stays byte-identical to before.
  let statesStr = '';
  if (line.event.fragments.length === 1) {
    statesStr = stateKey(firstStateInto(line, 0, styles, keyState));
  } else {
    const states = evalStates(line, 0, styles);
    for (let i = 0; i < states.length; i++) statesStr += stateKey(states[i]);
  }

  key = `${line.event.layer}|${line.style.name}|${line.an}|${line.wrapStyle}|` +
    `${line.margins.l},${line.margins.r},${line.margins.v}|${line.event.name}|${line.event.effect}|` +
    `${line.plated ? 1 : 0}|${line.kerning ? 1 : 0}|${p}|${org}|${move}|${fad}|${fade}|${timing}|` +
    `${fragsStr}|${statesStr}`;
  lineMemo(line).visualKey = key;
  return key;
}

/** Float-bits mixer for the visual-key hash (no temporary strings). */
const mixBuf = new ArrayBuffer(8);
const mixF64 = new Float64Array(mixBuf);
const mixU32 = new Uint32Array(mixBuf);
const mixNum = (h: number, v: number): number => {
  mixF64[0] = v;
  h = Math.imul(h ^ mixU32[0], 16777619);
  h = Math.imul(h ^ mixU32[1], 16777619);
  return h >>> 0;
};
const mixStr = (h: number, s: string): number => {
  h = mixNum(h, s.length);
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
};
const mixArr = (h: number, a: readonly number[] | undefined): number => {
  if (!a || a.length === 0) return mixNum(h, -1);
  h = mixNum(h, a.length);
  for (let i = 0; i < a.length; i++) h = mixNum(h, a[i]);
  return h;
};

const drawingHash = (d: readonly DrawCommand[] | undefined): number => {
  if (!d) return 0;
  let h = 2166136261;
  h = mixInt(h, d.length);
  for (let i = 0; i < d.length; i++) {
    const c = d[i];
    h = mixStr(h, c.cmd);
    h = mixInt(h, c.pts.length);
    for (let j = 0; j < c.pts.length; j++) {
      h = mixNum(h, c.pts[j][0]);
      h = mixNum(h, c.pts[j][1]);
    }
  }
  return h >>> 0;
};

const sameDrawing = (a: readonly DrawCommand[] | undefined, b: readonly DrawCommand[] | undefined): boolean => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x.cmd !== y.cmd || x.pts.length !== y.pts.length) return false;
    for (let j = 0; j < x.pts.length; j++) {
      if (x.pts[j][0] !== y.pts[j][0] || x.pts[j][1] !== y.pts[j][1]) return false;
    }
  }
  return true;
};

/** Normalized state key numbers (same rounding as `getVisualKey`) in a reusable scratch array. */
const NORM_N = 26;
const normScratch = new Float64Array(NORM_N);
const normalizeState = (s: TextState, out: Float64Array): string => {
  out[0] = s.c1; out[1] = s.c2; out[2] = s.c3; out[3] = s.c4;
  out[4] = s.a1; out[5] = s.a2; out[6] = s.a3; out[7] = s.a4;
  out[8] = Math.round(s.frx * 100); out[9] = Math.round(s.fry * 100); out[10] = Math.round(s.frz * 100);
  out[11] = Math.round(s.fscx * 100); out[12] = Math.round(s.fscy * 100);
  out[13] = Math.round(s.fax * 1000); out[14] = Math.round(s.fay * 1000);
  out[15] = s.fs;
  out[16] = s.b ? 1 : 0; out[17] = s.i ? 1 : 0; out[18] = s.u ? 1 : 0; out[19] = s.s ? 1 : 0;
  out[20] = Math.round(s.fsp * 100);
  out[21] = s.xshad; out[22] = s.yshad;
  out[23] = s.blur; out[24] = s.be; out[25] = s.pbo;
  return `${s.style.name}\u0000${s.fn}`;
};
const mixInt = (h: number, v: number): number => Math.imul(h ^ (v | 0), 16777619) >>> 0;
const sameArrKey = (x: readonly number[] | undefined, y: readonly number[] | undefined): boolean => {
  const nx = x ? x.length : 0, ny = y ? y.length : 0;
  if (nx !== ny) return false;
  for (let i = 0; i < nx; i++) if (x![i] !== y![i]) return false;
  return true;
};

type VisualGroup = {
  rep: PreparedLine;
  lt: AssEvent['lineTags'];
  frag: AssEvent['fragments'][number];
  drawHash: number;
  norm: Float64Array;
  fn: string;
  items: Array<{ line: PreparedLine; clip: StripClip; pos: number }>;
};

/** Exact equality of two single-fragment visual keys against a stored normalized group. */
const sameVisualSingle = (
  line: PreparedLine,
  lt: AssEvent['lineTags'],
  frag: AssEvent['fragments'][number],
  drawHash: number,
  norm: Float64Array,
  fn: string,
  g: VisualGroup,
): boolean => {
  const rep = g.rep;
  if (line.event.layer !== rep.event.layer || line.style.name !== rep.style.name || line.an !== rep.an) return false;
  if (line.wrapStyle !== rep.wrapStyle || line.plated !== rep.plated || line.kerning !== rep.kerning) return false;
  if (line.margins.l !== rep.margins.l || line.margins.r !== rep.margins.r || line.margins.v !== rep.margins.v) return false;
  if (line.event.name !== rep.event.name || line.event.effect !== rep.event.effect) return false;
  if (msOf(line.event.start) !== msOf(rep.event.start) || msOf(line.event.end) !== msOf(rep.event.end)) return false;
  const glt = g.lt;
  const posA = lt.pos, posB = glt.pos;
  if ((posA !== undefined) !== (posB !== undefined)) return false;
  if (posA && posB && (Math.round(posA[0] * 10) !== Math.round(posB[0] * 10) || Math.round(posA[1] * 10) !== Math.round(posB[1] * 10))) return false;
  const orgA = lt.org, orgB = glt.org;
  if ((orgA !== undefined) !== (orgB !== undefined)) return false;
  if (orgA && orgB && (Math.round(orgA[0] * 10) !== Math.round(orgB[0] * 10) || Math.round(orgA[1] * 10) !== Math.round(orgB[1] * 10))) return false;
  if (!sameArrKey(lt.move, glt.move) || !sameArrKey(lt.fad, glt.fad) || !sameArrKey(lt.fade, glt.fade)) return false;
  const gf = g.frag;
  if (frag.drawingScale !== gf.drawingScale || frag.text !== gf.text) return false;
  if (drawHash !== g.drawHash || !sameDrawing(frag.drawing, gf.drawing)) return false;
  if (fn !== g.fn) return false;
  const gnorm = g.norm;
  for (let i = 0; i < NORM_N; i++) if (norm[i] !== gnorm[i]) return false;
  return true;
};

function hashVisualSingle(
  line: PreparedLine,
  lt: AssEvent['lineTags'],
  frag: AssEvent['fragments'][number],
  drawHash: number,
  norm: Float64Array,
  fn: string,
): number {
  let h = 2166136261;
  h = mixInt(h, line.event.layer);
  h = mixStr(h, line.style.name);
  h = mixInt(h, line.an);
  h = mixInt(h, line.wrapStyle);
  h = mixInt(h, line.margins.l); h = mixInt(h, line.margins.r); h = mixInt(h, line.margins.v);
  h = mixStr(h, line.event.name); h = mixStr(h, line.event.effect);
  h = mixInt(h, line.plated ? 1 : 0); h = mixInt(h, line.kerning ? 1 : 0);
  if (lt.pos) { h = mixInt(h, 1); h = mixInt(h, Math.round(lt.pos[0] * 10)); h = mixInt(h, Math.round(lt.pos[1] * 10)); } else h = mixInt(h, 0);
  if (lt.org) { h = mixInt(h, 1); h = mixInt(h, Math.round(lt.org[0] * 10)); h = mixInt(h, Math.round(lt.org[1] * 10)); } else h = mixInt(h, 0);
  h = mixArr(h, lt.move); h = mixArr(h, lt.fad); h = mixArr(h, lt.fade);
  h = mixInt(h, msOf(line.event.start)); h = mixInt(h, msOf(line.event.end));
  h = mixNum(h, frag.drawingScale); h = mixStr(h, frag.text); h = mixInt(h, drawHash);
  for (let i = 0; i < NORM_N; i++) h = mixNum(h, norm[i]);
  return mixStr(h, fn);
}

type StripItem = { line: PreparedLine; clip: StripClip; pos: number };

/** True when two exact convex quads share positive area. Touching edges/corners do not count (z-order is irrelevant there). */
const quadsOverlap = (a: readonly number[], b: readonly number[]): boolean => {
  for (let poly = 0; poly < 2; poly++) {
    const p = poly === 0 ? a : b;
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) & 3;
      const ex = p[j * 2] - p[i * 2];
      const ey = p[j * 2 + 1] - p[i * 2 + 1];
      const nx = -ey, ny = ex;
      let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
      for (let q = 0; q < 4; q++) {
        const av = a[q * 2] * nx + a[q * 2 + 1] * ny;
        const bv = b[q * 2] * nx + b[q * 2 + 1] * ny;
        if (av < aMin) aMin = av; if (av > aMax) aMax = av;
        if (bv < bMin) bMin = bv; if (bv > bMax) bMax = bv;
      }
      if (aMax <= bMin + 1e-6 || bMax <= aMin + 1e-6) return false;
    }
  }
  return true;
};

const f3 = (n: number): string => String(Math.round(n * 1000) / 1000);

/** Exact quads of a cluster's strips in source order, deduped by clip object. */
const quadUnionQuads = (items: readonly StripItem[]): number[] => {
  const quads: number[] = [];
  const seen = new Set<object>();
  for (let i = 0; i < items.length; i++) {
    const clip = items[i].clip;
    if (seen.has(clip)) continue;
    seen.add(clip);
    const q = clip.quad;
    quads.push(q[0], q[1], q[2], q[3], q[4], q[5], q[6], q[7]);
  }
  return quads;
};

/** ASS drawing text of a quad union (winding normalized so overlapping subpaths add; built lazily for quad-only consumers). */
const quadUnionDrawing = (quads: readonly number[]): string => {
  let d = '';
  for (let i = 0; i + 7 < quads.length; i += 8) {
    const q = quads;
    let area = 0;
    for (let j = 0; j < 4; j++) {
      const k = (j + 1) & 3;
      area += q[i + j * 2] * q[i + k * 2 + 1] - q[i + k * 2] * q[i + j * 2 + 1];
    }
    d += area >= 0
      ? `M ${f3(q[i])} ${f3(q[i + 1])} L ${f3(q[i + 2])} ${f3(q[i + 3])} L ${f3(q[i + 4])} ${f3(q[i + 5])} L ${f3(q[i + 6])} ${f3(q[i + 7])} Z `
      : `M ${f3(q[i])} ${f3(q[i + 1])} L ${f3(q[i + 6])} ${f3(q[i + 7])} L ${f3(q[i + 4])} ${f3(q[i + 5])} L ${f3(q[i + 2])} ${f3(q[i + 3])} Z `;
  }
  return d.trimEnd();
};

interface OverlapCtx {
  input: readonly PreparedLine[];
  /** All lines with strip geometry (including translucent/animated ones), spatially indexed for z-order overlap checks. */
  vByX: StripItem[];
  hByY: StripItem[];
  /** Positions of lines without strip geometry (text, wide/inverse clips, ...); conservative: any simultaneous one splits. */
  nonStripPos: number[];
}

function flushCluster(
  cluster: { isVertical: boolean; items: StripItem[] },
  out: PreparedLine[],
  ctx: OverlapCtx,
): void {
  if (cluster.items.length === 1) {
    out.push(cluster.items[0].line);
    return;
  }
  // A merged element can only sit in one place in paint order: among lines active at the same time, its members must be
  // consecutive. Lines whose interval does not overlap this cluster's interval are never on screen with it (a worker reads
  // many timestamps in one window, so their file positions must not split the cluster).
  let minPos = Infinity, maxPos = -Infinity;
  for (let i = 0; i < cluster.items.length; i++) {
    const p = cluster.items[i].pos;
    if (p < minPos) minPos = p;
    if (p > maxPos) maxPos = p;
  }
  const ref = cluster.items[0].line.event;
  const refStart = msOf(ref.start), refEnd = msOf(ref.end);
  const members = new Set<number>();
  for (let i = 0; i < cluster.items.length; i++) members.add(cluster.items[i].pos);
  const simultaneous = (l: AssEvent): boolean => msOf(l.start) < refEnd && msOf(l.end) > refStart;
  let interleaved = false;

  // A simultaneous non-strip line (text, wide/inverse clip, ...) between members may overlap anything: conservative split.
  const nsp = ctx.nonStripPos;
  let nlo = 0, nhi = nsp.length;
  while (nlo < nhi) { const mid = (nlo + nhi) >> 1; if (nsp[mid] < minPos) nlo = mid + 1; else nhi = mid; }
  for (let i = nlo; i < nsp.length && nsp[i] <= maxPos; i++) {
    if (simultaneous(ctx.input[nsp[i]].event)) { interleaved = true; break; }
  }

  if (!interleaved) {
    const checkedGeom = new Set<object>();
    for (let m = 0; m < cluster.items.length && !interleaved; m++) {
      const c = cluster.items[m].clip;
      if (checkedGeom.has(c)) continue;
      checkedGeom.add(c);
      // Only nearby strips can share pixels: each strip is at most STRIP_MAX_THICKNESS thick across its axis.
      let lo = 0, hi = ctx.vByX.length;
      const vFrom = c.x1 - STRIP_MAX_THICKNESS - 0.01;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (ctx.vByX[mid].clip.x1 < vFrom) lo = mid + 1; else hi = mid; }
      for (let i = lo; i < ctx.vByX.length; i++) {
        const f = ctx.vByX[i];
        const fc = f.clip;
        if (fc.x1 >= c.x2) break;
        if (members.has(f.pos) || f.pos < minPos || f.pos > maxPos) continue;
        if (!simultaneous(f.line.event) || fc.x2 <= c.x1 + 1e-6 || fc.y1 >= c.y2 - 1e-6 || fc.y2 <= c.y1 + 1e-6) continue;
        if (quadsOverlap(fc.quad, c.quad)) { interleaved = true; break; }
      }
      if (interleaved) break;
      lo = 0; hi = ctx.hByY.length;
      const hFrom = c.y1 - STRIP_MAX_THICKNESS - 0.01;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (ctx.hByY[mid].clip.y1 < hFrom) lo = mid + 1; else hi = mid; }
      for (let i = lo; i < ctx.hByY.length; i++) {
        const f = ctx.hByY[i];
        const fc = f.clip;
        if (fc.y1 >= c.y2) break;
        if (members.has(f.pos) || f.pos < minPos || f.pos > maxPos) continue;
        if (!simultaneous(f.line.event) || fc.y2 <= c.y1 + 1e-6 || fc.x1 >= c.x2 - 1e-6 || fc.x2 <= c.x1 + 1e-6) continue;
        if (quadsOverlap(fc.quad, c.quad)) { interleaved = true; break; }
      }
    }
  }
  if (interleaved) {
    for (let i = 0; i < cluster.items.length; i++) out.push(cluster.items[i].line);
    return;
  }

  // Base is the first line in paint order, and the merged line keeps its index so z-order is unchanged.
  let baseItem = cluster.items[0];
  let lastItem = cluster.items[0];
  for (let i = 1; i < cluster.items.length; i++) {
    const it = cluster.items[i];
    if (it.line.event.index < baseItem.line.event.index) baseItem = it;
    if (it.line.event.index > lastItem.line.event.index) lastItem = it;
  }
  const base = baseItem.line;

  // A plain union rect is exact only when every piece is an axis-aligned rect with the same perpendicular span and no gaps
  // along the strip axis. Anything else (slanted quads, mixed spans, gaps) keeps every exact quad in a multi-contour mask.
  let rect: [number, number, number, number] | null = null;
  let allAxis = true;
  for (let i = 0; i < cluster.items.length; i++) if (!cluster.items[i].clip.axisRect) { allAxis = false; break; }
  if (allAxis) {
    const sorted = cluster.items.slice().sort((a, b) => cluster.isVertical ? a.clip.x1 - b.clip.x1 : a.clip.y1 - b.clip.y1);
    const first = sorted[0].clip;
    rect = [first.x1, first.y1, first.x2, first.y2];
    for (let i = 1; i < sorted.length; i++) {
      const c = sorted[i].clip;
      if (cluster.isVertical) {
        if (c.y1 !== first.y1 || c.y2 !== first.y2 || c.x1 > rect[2]) { rect = null; break; }
        if (c.x2 > rect[2]) rect[2] = c.x2;
      } else {
        if (c.x1 !== first.x1 || c.x2 !== first.x2 || c.y1 > rect[3]) { rect = null; break; }
        if (c.y2 > rect[3]) rect[3] = c.y2;
      }
    }
  }
  let lineTags: AssEvent['lineTags'];
  if (rect) {
    lineTags = {
      ...base.event.lineTags,
      clip: { inverse: false, rect },
      vclip: undefined,
    };
  } else {
    const quads = quadUnionQuads(cluster.items);
    let drawing: string | null = null;
    const vclip: ClipSpec = {
      inverse: false,
      quads,
      scale: 1,
      get drawing(): string {
        return drawing ?? (drawing = quadUnionDrawing(quads));
      },
    };
    lineTags = {
      ...base.event.lineTags,
      clip: undefined,
      vclip,
    };
  }

  const coalescedId = `coalesced:${base.event.id}:${lastItem.line.event.id}:${cluster.items.length}`;
  const coalescedLine: PreparedLine = {
    ...base,
    event: {
      ...base.event,
      id: coalescedId,
      lineTags,
    },
    memo: undefined,
    clipTransitions: [],
  };
  out.push(coalescedLine);
}

/** Template lines from `prepareWindowLines` share `zeroState`; their visual key is identical, so hash/group once per template. */
const templateGroups = new WeakMap<object, VisualGroup | null>();

export function coalesceStripLines(lines: readonly PreparedLine[], styles: Map<string, AssStyle>): PreparedLine[] {
  if (lines.length <= 1) return lines.slice();

  const nonStrip: PreparedLine[] = [];
  const stripCandidates: StripItem[] = [];
  const allStrips: StripItem[] = [];
  const nonStripPos: number[] = [];
  const allGroups: StripItem[][] = [];
  const slowGroups = new Map<string, StripItem[]>();
  const buckets = new Map<number, VisualGroup[]>();

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const clip = extractStripClip(l);
    if (!clip) {
      nonStrip.push(l);
      nonStripPos.push(i);
      continue;
    }
    const item: StripItem = { line: l, clip, pos: i };
    allStrips.push(item);
    const frags = l.event.fragments;
    if (frags.length === 1) {
      const shared = l.zeroState;
      if (shared) {
        const cached = templateGroups.get(shared);
        if (cached !== undefined) {
          if (cached === null) { nonStrip.push(l); continue; }
          stripCandidates.push(item);
          cached.items.push(item);
          continue;
        }
        if (!opaqueStateOK(shared)) { templateGroups.set(shared, null); nonStrip.push(l); continue; }
      }
      const state = shared ?? stateAtZeroInto(l, styles, keyState);
      if (!shared && !opaqueStateOK(state)) { nonStrip.push(l); continue; }
      stripCandidates.push(item);
      const lt = l.event.lineTags;
      const frag = frags[0];
      const dHash = drawingHash(frag.drawing);
      const fn = normalizeState(state, normScratch);
      const hash = hashVisualSingle(l, lt, frag, dHash, normScratch, fn);
      let bucket = buckets.get(hash);
      if (!bucket) buckets.set(hash, bucket = []);
      let found: VisualGroup | undefined;
      for (let q = 0; q < bucket.length; q++) {
        if (sameVisualSingle(l, lt, frag, dHash, normScratch, fn, bucket[q])) { found = bucket[q]; break; }
      }
      if (!found) {
        const norm = new Float64Array(NORM_N);
        norm.set(normScratch);
        found = { rep: l, lt, frag, drawHash: dHash, norm, fn, items: [] };
        bucket.push(found);
      }
      if (shared) templateGroups.set(shared, found);
      found.items.push(item);
    } else {
      if (!isOpaqueLine(l, styles)) { nonStrip.push(l); continue; }
      stripCandidates.push(item);
      const key = getVisualKey(l, styles);
      let g = slowGroups.get(key);
      if (!g) slowGroups.set(key, g = []);
      g.push(item);
    }
  }

  if (stripCandidates.length <= 1) return lines.slice();
  const vByX = allStrips.filter((s) => s.clip.isVertical).sort((a, b) => a.clip.x1 - b.clip.x1);
  const hByY = allStrips.filter((s) => !s.clip.isVertical).sort((a, b) => a.clip.y1 - b.clip.y1);
  const ctx: OverlapCtx = { input: lines, vByX, hByY, nonStripPos };
  for (const bucket of buckets.values()) for (const g of bucket) allGroups.push(g.items);
  for (const g of slowGroups.values()) allGroups.push(g);

  const coalescedStrips: PreparedLine[] = [];

  for (const group of allGroups) {
    if (group.length === 1) {
      coalescedStrips.push(group[0].line);
      continue;
    }

    let verticalCount = 0;
    for (let i = 0; i < group.length; i++) {
      if (group[i].clip.isVertical) verticalCount++;
    }
    const vertical = group.filter((it) => it.clip.isVertical === (verticalCount >= group.length / 2));
    if (vertical.length > 1) {
      vertical.sort((a, b) => a.clip.x1 - b.clip.x1);
      flushCluster({ isVertical: verticalCount >= group.length / 2, items: vertical }, coalescedStrips, ctx);
    } else if (vertical.length === 1) {
      coalescedStrips.push(vertical[0].line);
    }
    const rest = group.filter((it) => it.clip.isVertical !== (verticalCount >= group.length / 2));
    for (let i = 0; i < rest.length; i++) coalescedStrips.push(rest[i].line);
  }

  const combined = [...nonStrip, ...coalescedStrips];
  combined.sort((a, b) => a.event.layer - b.event.layer || a.event.index - b.event.index);
  return combined;
}

export const isStripClip = (line: PreparedLine): boolean => {
  return getStripClip(line) !== null;
};

/**
 * True when duplicated rows of this line are interchangeable in paint order: opaque strip lines repaint their exact
 * pixels, so only the last copy changes the final image (coalescing merges identical copies the same way). A worker can
 * skip the earlier duplicates of a track-serialized file before the expensive preparation/coalescing pass.
 */
export const isOpaqueStripLine = (line: PreparedLine, styles: Map<string, AssStyle>): boolean => {
  if (line.animated || line.hasTransitions || line.clipTransitions.length > 0) return false;
  if (!extractStripClip(line)) return false;
  return isOpaqueLine(line, styles);
};

/** Exact strip quad of a line for the worker wire (a single strip keeps its own event id instead of a coalesced one). */
export const stripClipQuad = (line: PreparedLine): number[] | null => extractStripClip(line)?.quad ?? null;

export const isVectorDrawing = (line: PreparedLine): boolean => {
  if (line.event.lineTags.vclip?.drawing) return true;
  return line.event.fragments.some((f) => f.drawingScale > 0 || !!f.drawing);
};

export const hasActualText = (line: PreparedLine): boolean => {
  return line.event.fragments.some((f) => f.drawingScale === 0 && f.text.trim().length > 0);
};
