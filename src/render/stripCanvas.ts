import { firstStateInto, type PreparedLine } from '../anim/Prepared';
import type { TextState } from '../anim/State';
import { msOf } from '../core/time';
import { alignX, alignY } from '../layout/Anchor';
import type { DrawCommand } from '../types/script';

import { cssColor } from './color';
import type { LineEnv } from './LineView';
import type { Overlay } from './Overlay';

/**
 * Fast path for dense frame-by-frame strip scenes whose visible lines are mostly vector-clipped polygon drawings: the
 * clipped polygons are computed in layout coordinates and filled in one canvas in paint order, instead of forcing the
 * browser to paint hundreds of CSS clip paths and 3D transforms every frame. When the remaining lines are all above or
 * all below the supported ones (e.g. one caption on top of the effect), those few stay in the DOM and the rest are drawn
 * here; if unsupported lines are interleaved or any geometry does not qualify, the frame uses the DOM only.
 *
 * The per-frame path is allocation-light: matrices, polygons and the convex clipper all write into module scratch
 * buffers, since a dense scene calls this for a few hundred lines on every frame.
 */

const PERSPECTIVE = 312.5;
/** Layout-unit overlap of strip masks: AA edges of adjacent coalesced fills must sit inside the neighbour's solid interior. */
const BLEED = 1.0;

// Matrix scratch (16 numbers each). prepare() is synchronous and non-reentrant, so one set is enough.
const M0 = new Float64Array(16), M1 = new Float64Array(16), M2 = new Float64Array(16), M3 = new Float64Array(16), M4 = new Float64Array(16);
const M5 = new Float64Array(16), M6 = new Float64Array(16), M7 = new Float64Array(16);
const setTranslate = (m: Float64Array, x: number, y: number, z = 0): Float64Array => {
  m.fill(0); m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1; m[3] = x; m[7] = y; m[11] = z; return m;
};
const setScale = (m: Float64Array, x: number, y: number): Float64Array => {
  m.fill(0); m[0] = x; m[5] = y; m[10] = 1; m[15] = 1; return m;
};
const setPerspective = (m: Float64Array, d: number): Float64Array => {
  m.fill(0); m[0] = 1; m[5] = 1; m[10] = 1; m[14] = -1 / d; m[15] = 1; return m;
};
const setRotX = (m: Float64Array, deg: number): Float64Array => {
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  m.fill(0); m[0] = 1; m[5] = c; m[6] = -s; m[9] = s; m[10] = c; m[15] = 1; return m;
};
const setRotY = (m: Float64Array, deg: number): Float64Array => {
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  m.fill(0); m[0] = c; m[2] = s; m[5] = 1; m[8] = -s; m[10] = c; m[15] = 1; return m;
};
const setRotZ = (m: Float64Array, deg: number): Float64Array => {
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  m.fill(0); m[0] = c; m[1] = -s; m[4] = s; m[5] = c; m[10] = 1; m[15] = 1; return m;
};
const mulTo = (out: Float64Array, a: Float64Array, b: Float64Array): Float64Array => {
  const a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7];
  const a8 = a[8], a9 = a[9], a10 = a[10], a11 = a[11], a12 = a[12], a13 = a[13], a14 = a[14], a15 = a[15];
  for (let j = 0; j < 4; j++) {
    const b0 = b[j], b1 = b[4 + j], b2 = b[8 + j], b3 = b[12 + j];
    out[j] = a0 * b0 + a1 * b1 + a2 * b2 + a3 * b3;
    out[4 + j] = a4 * b0 + a5 * b1 + a6 * b2 + a7 * b3;
    out[8 + j] = a8 * b0 + a9 * b1 + a10 * b2 + a11 * b3;
    out[12 + j] = a12 * b0 + a13 * b1 + a14 * b2 + a15 * b3;
  }
  return out;
};
const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const deg = (ratio: number): number => r3((Math.atan(ratio) * 180) / Math.PI);

// Polygon scratch for the drawing outline and the clipper (points <= 16; anything more complex falls back to the DOM).
const SRC_X = new Float64Array(16), SRC_Y = new Float64Array(16);
const PROJ_X = new Float64Array(16), PROJ_Y = new Float64Array(16);
const QA_X = new Float64Array(24), QA_Y = new Float64Array(24);
const QB_X = new Float64Array(24), QB_Y = new Float64Array(24);

const areaFlat = (xs: Float64Array, ys: Float64Array, n: number): number => {
  let a = 0;
  for (let i = 0; i < n; i++) {
    const j = i + 1 === n ? 0 : i + 1;
    a += xs[i] * ys[j] - xs[j] * ys[i];
  }
  return a / 2;
};

/** Convex polygon from m + l commands into the scratch arrays; returns point count or 0. */
const polygonOfInto = (cmds: readonly DrawCommand[]): number => {
  if (cmds.length < 2 || cmds[0].cmd !== 'm' || cmds[0].pts.length !== 1) return 0;
  let n = 0;
  SRC_X[n] = cmds[0].pts[0][0]; SRC_Y[n++] = cmds[0].pts[0][1];
  for (let i = 1; i < cmds.length; i++) {
    const c = cmds[i];
    if (c.cmd !== 'l' || c.pts.length === 0) return 0;
    for (let j = 0; j < c.pts.length; j++) {
      if (n >= 16) return 0;
      SRC_X[n] = c.pts[j][0]; SRC_Y[n++] = c.pts[j][1];
    }
  }
  if (n > 3 && SRC_X[0] === SRC_X[n - 1] && SRC_Y[0] === SRC_Y[n - 1]) n--;
  if (n < 3) return 0;
  if (areaFlat(SRC_X, SRC_Y, n) < 0) {
    for (let i = 0, j = n - 1; i < j; i++, j--) {
      const tx = SRC_X[i]; SRC_X[i] = SRC_X[j]; SRC_X[j] = tx;
      const ty = SRC_Y[i]; SRC_Y[i] = SRC_Y[j]; SRC_Y[j] = ty;
    }
  }
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const a = i, b = (i + 1) % n, c = (i + 2) % n;
    const z = (SRC_X[b] - SRC_X[a]) * (SRC_Y[c] - SRC_Y[b]) - (SRC_Y[b] - SRC_Y[a]) * (SRC_X[c] - SRC_X[b]);
    if (Math.abs(z) < 1e-9) return 0;
    const s = z > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return 0;
  }
  return n;
};

/** Sutherland–Hodgman clip of a 4-point subject (in QB scratch) against the projected drawing polygon in PROJ scratch. */
const clipQuad = (qvX: Float64Array, qvY: Float64Array, clipN: number): number => {
  for (let i = 0; i < 4; i++) { QB_X[i] = qvX[i]; QB_Y[i] = qvY[i]; }
  let srcX = QB_X, srcY = QB_Y, dstX = QA_X, dstY = QA_Y, count = 4;
  for (let i = 0; i < clipN && count > 0; i++) {
    const ax = PROJ_X[i], ay = PROJ_Y[i];
    const b = i + 1 === clipN ? 0 : i + 1;
    const ex = PROJ_X[b] - ax, ey = PROJ_Y[b] - ay;
    let out = 0;
    let s = count - 1;
    let sSide = ex * (srcY[s] - ay) - ey * (srcX[s] - ax);
    for (let j = 0; j < count; j++) {
      const eSide = ex * (srcY[j] - ay) - ey * (srcX[j] - ax);
      if (eSide >= -1e-9) {
        if (sSide < -1e-9) {
          const t = sSide / (sSide - eSide);
          dstX[out] = srcX[s] + t * (srcX[j] - srcX[s]);
          dstY[out++] = srcY[s] + t * (srcY[j] - srcY[s]);
        }
        dstX[out] = srcX[j]; dstY[out++] = srcY[j];
      } else if (sSide >= -1e-9) {
        const t = sSide / (sSide - eSide);
        dstX[out] = srcX[s] + t * (srcX[j] - srcX[s]);
        dstY[out++] = srcY[s] + t * (srcY[j] - srcY[s]);
      }
      s = j; sSide = eSide;
    }
    count = out;
    const tx = srcX; srcX = dstX; dstX = tx;
    const ty = srcY; srcY = dstY; dstY = ty;
  }
  if (count > 0) {
    // Result ends in src (ping-pong); copy to QA for the caller's fixed scratch.
    if (srcX !== QA_X) {
      for (let i = 0; i < count; i++) { QA_X[i] = srcX[i]; QA_Y[i] = srcY[i]; }
    }
  }
  return count;
};

const scratchState = {} as TextState;

interface StripPaint {
  polyOff: number;
  polyN: number;
  clipRect: readonly number[] | null;
  maskQuads: readonly number[] | Float32Array | null;
  color: string;
}

export class StripCanvas {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private shown = false;
  private placed = '';
  private bw = 0;
  private bh = 0;
  /** Projected drawing polygons for one frame, packed into a flat buffer (grown as needed). */
  private polyBuf = new Float64Array(4096);
  private paints: StripPaint[] = [];
  private mask = new Uint8Array(0);
  private readonly colorCache = new Map<number, string>();
  private qvX = new Float64Array(4);
  private qvY = new Float64Array(4);
  /** Last projected drawing outline: consecutive lines in a typeset frame share their transform and drawing. */
  private lastGeomValid = false;
  private lastGeom = new Float64Array(14);
  private lastSrc = new Float64Array(32);
  private lastSrcN = 0;
  private lastPolyOff = 0;
  private lastPolyN = 0;

  constructor(private readonly overlay: Overlay) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'par-strip-canvas';
    const s = this.canvas.style;
    s.position = 'absolute';
    s.left = '0px';
    s.top = '0px';
    s.pointerEvents = 'none';
    s.display = 'none';
    s.transformOrigin = '0 0';
    let ctx: CanvasRenderingContext2D | null = null;
    try { ctx = this.canvas.getContext('2d', { alpha: true }); } catch { ctx = null; }
    this.ctx = ctx;
  }

  get available(): boolean { return this.ctx !== null; }

  clear(): void {
    if (!this.ctx) return;
    if (this.shown) {
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.bw, this.bh);
    }
  }

  /** Hides, clears and detaches the canvas when the frame does not use it. */
  hide(): void {
    if (!this.ctx) return;
    if (!this.shown && !this.canvas.parentNode) return;
    this.clear();
    if (this.shown) {
      this.canvas.style.display = 'none';
      this.shown = false;
    }
    this.canvas.remove();
    this.placed = '';
  }

  /** Copies the stage placement (same layout box and scale transform) onto the sibling canvas. */
  private syncPlacement(env: LineEnv, above: boolean): void {
    const stage = this.overlay.stage.style;
    const css = this.canvas.style;
    css.width = `${env.layout.width}px`;
    css.height = `${env.layout.height}px`;
    css.left = stage.left;
    css.top = stage.top;
    css.transform = stage.transform;
    const wanted = `${above ? 'a' : 'b'}|${stage.left}|${stage.top}|${stage.transform}`;
    if (this.placed !== wanted) {
      this.placed = wanted;
      if (above) this.overlay.root.appendChild(this.canvas);
      else this.overlay.root.insertBefore(this.canvas, this.overlay.stage);
    }
  }

  private show(env: LineEnv, above: boolean): CanvasRenderingContext2D {
    const ctx = this.ctx!;
    const scale = env.devScale && env.devScale > 0 ? env.devScale : 1;
    const pw = Math.max(1, Math.round(env.layout.width * scale));
    const ph = Math.max(1, Math.round(env.layout.height * scale));
    if (this.bw !== pw || this.bh !== ph) {
      this.bw = pw; this.bh = ph;
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    if (!this.shown) {
      this.canvas.style.display = 'block';
      this.shown = true;
    }
    this.syncPlacement(env, above);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, env.layout.width, env.layout.height);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    return ctx;
  }

  /** Fills `paint` for one line into `out`; returns false when the line is not a supported static clipped polygon. */
  private prepareInto(line: PreparedLine, tMs: number, env: LineEnv, out: StripPaint): boolean {
    out.clipRect = null; out.maskQuads = null; out.polyN = 0;
    if (line.animated || line.plated || line.clipTransitions.length > 0) return false;
    const frags = line.event.fragments;
    if (frags.length !== 1) return false;
    const frag = frags[0];
    if (frag.drawingScale <= 0 || !frag.drawing || frag.karaoke) return false;
    const lt = line.event.lineTags;
    if (!lt.pos || lt.move || (lt.clip && lt.vclip)) return false;
    let clipRect: readonly number[] | null = null;
    let maskQuads: readonly number[] | Float32Array | null = null;
    if (lt.clip) {
      if (lt.clip.inverse || !lt.clip.rect) return false;
      clipRect = lt.clip.rect;
    } else if (lt.vclip) {
      if (lt.vclip.inverse || !lt.vclip.quads || lt.vclip.quads.length < 8 || lt.vclip.quads.length % 8 !== 0) return false;
      maskQuads = lt.vclip.quads;
    } else return false;

    const st = firstStateInto(line, tMs - msOf(line.event.start), env.styles, scratchState);
    if (st.xbord !== 0 || st.ybord !== 0 || st.blur !== 0 || st.be !== 0 || st.xshad !== 0 || st.yshad !== 0 || st.pbo !== 0 || st.fscy === 0 || st.fscx === 0) return false;
    const pn = polygonOfInto(frag.drawing);
    if (!pn) return false;
    let minX = SRC_X[0], maxX = SRC_X[0], minY = SRC_Y[0], maxY = SRC_Y[0];
    for (let i = 1; i < pn; i++) {
      const x = SRC_X[i], y = SRC_Y[i];
      if (x < minX) minX = x; else if (x > maxX) maxX = x;
      if (y < minY) minY = y; else if (y > maxY) maxY = y;
    }
    const wb = maxX - minX, hb = maxY - minY;
    if (!(wb > 0 && hb > 0)) return false;

    const sRaw = st.fscy / 100 / Math.pow(2, frag.drawingScale - 1);
    const s = Math.round(sRaw * 1e5) / 1e5;
    const ax = alignX(line.an), ay = alignY(line.an);
    const wBox = r3(wb * sRaw), hBox = r3(hb * sRaw);
    const ox = ax * wBox, oy = ay * hBox;
    const p0 = r3(lt.pos[0]), p1 = r3(lt.pos[1]);
    const brx = r3(st.fscx / st.fscy);
    const fax = st.fax, fay = st.fay;
    const orgRaw = lt.org ?? lt.pos;
    const orgX = r3(orgRaw[0]), orgY = r3(orgRaw[1]);
    const g = this.lastGeom;
    let same = this.lastGeomValid && this.lastSrcN === pn && g[0] === sRaw && g[1] === s && g[2] === ox && g[3] === oy
      && g[4] === p0 && g[5] === p1 && g[6] === brx && g[7] === fax && g[8] === fay && g[9] === orgX && g[10] === orgY
      && g[11] === st.frx && g[12] === st.fry && g[13] === st.frz;
    if (same) {
      for (let i = 0; i < pn; i++) if (this.lastSrc[i] !== SRC_X[i] || this.lastSrc[16 + i] !== SRC_Y[i]) { same = false; break; }
    }
    if (same) {
      const need = out.polyOff + this.lastPolyN * 2;
      if (this.polyBuf.length < need) {
        let cap = this.polyBuf.length * 2;
        while (cap < need) cap *= 2;
        const nb = new Float64Array(cap);
        nb.set(this.polyBuf);
        this.polyBuf = nb;
      }
      for (let i = 0; i < this.lastPolyN * 2; i++) this.polyBuf[out.polyOff + i] = this.polyBuf[this.lastPolyOff + i];
      this.lastPolyOff = out.polyOff;
      out.polyN = this.lastPolyN;
      out.clipRect = clipRect;
      out.maskQuads = maskQuads;
      const ck0 = st.c1 * 256 + (st.a1 & 255);
      let color0 = this.colorCache.get(ck0);
      if (color0 === undefined) {
        if (this.colorCache.size > 4096) this.colorCache.clear();
        color0 = cssColor(st.c1, st.a1);
        this.colorCache.set(ck0, color0);
      }
      out.color = color0;
      return true;
    }
    let box = M0;
    setTranslate(M1, -ox, -oy);
    if (fax !== 0 || fay !== 0) {
      let xx = 1, xy = 0, yx = 0, yy = 1;
      if (fay === 0) xy = r3(Math.tan((deg(fax) * Math.PI) / 180));
      else if (fax === 0) yx = r3(Math.tan((deg(fay) * Math.PI) / 180));
      else { xy = r3(fax); yx = r3(fay); }
      M2.fill(0); M2[0] = xx; M2[1] = xy; M2[4] = yx; M2[5] = yy; M2[10] = 1; M2[15] = 1;
      mulTo(M3, M1, M2);
      setTranslate(M2, p0, p1);
      setScale(M4, brx, 1);
      mulTo(M1, M2, M4);
      mulTo(box, M1, M3);
    } else {
      setTranslate(M2, p0, p1);
      setScale(M3, brx, 1);
      mulTo(M4, M2, M3);
      mulTo(box, M4, M1);
    }
    const lPool: Float64Array[] = [M5, M6, M7];
    let li = 0;
    let layer: Float64Array = lPool[0];
    setTranslate(layer, orgX, orgY);
    const nextLayer = (): Float64Array => { li = li + 1 === 3 ? 0 : li + 1; return lPool[li]; };
    if (st.frx !== 0 || st.fry !== 0) { setPerspective(M2, PERSPECTIVE); const nxt = nextLayer(); mulTo(nxt, layer, M2); layer = nxt; }
    if (st.fry !== 0) { setRotY(M2, st.fry); const nxt = nextLayer(); mulTo(nxt, layer, M2); layer = nxt; }
    if (st.frx !== 0) { setRotX(M2, st.frx); const nxt = nextLayer(); mulTo(nxt, layer, M2); layer = nxt; }
    if (st.frz !== 0) { setRotZ(M2, -st.frz); const nxt = nextLayer(); mulTo(nxt, layer, M2); layer = nxt; }
    setTranslate(M2, -orgX, -orgY);
    { const nxt = nextLayer(); mulTo(nxt, layer, M2); layer = nxt; }
    setScale(M2, s, s);
    mulTo(M3, layer, box);
    const total = mulTo(M4, M3, M2);

    if (this.polyBuf.length < out.polyOff + pn * 2) {
      let cap = this.polyBuf.length * 2;
      while (cap < out.polyOff + pn * 2) cap *= 2;
      const nb = new Float64Array(cap);
      nb.set(this.polyBuf);
      this.polyBuf = nb;
    }
    let base = out.polyOff;
    let signW = 0;
    for (let i = 0; i < pn; i++) {
      const x = SRC_X[i], y = SRC_Y[i];
      const X = total[0] * x + total[1] * y + total[3];
      const Y = total[4] * x + total[5] * y + total[7];
      const W = total[12] * x + total[13] * y + total[15];
      if (Math.abs(W) < 1e-9) return false;
      const sg = W > 0 ? 1 : -1;
      if (signW === 0) signW = sg;
      else if (sg !== signW) return false;
      PROJ_X[i] = X / W; PROJ_Y[i] = Y / W;
    }
    if (areaFlat(PROJ_X, PROJ_Y, pn) < 0) {
      for (let i = 0, j = pn - 1; i < j; i++, j--) {
        const tx = PROJ_X[i]; PROJ_X[i] = PROJ_X[j]; PROJ_X[j] = tx;
        const ty = PROJ_Y[i]; PROJ_Y[i] = PROJ_Y[j]; PROJ_Y[j] = ty;
      }
    }
    let sign = 0;
    for (let i = 0; i < pn; i++) {
      const a = i, b = (i + 1) % pn, c = (i + 2) % pn;
      const z = (PROJ_X[b] - PROJ_X[a]) * (PROJ_Y[c] - PROJ_Y[b]) - (PROJ_Y[b] - PROJ_Y[a]) * (PROJ_X[c] - PROJ_X[b]);
      if (Math.abs(z) < 1e-9) return false;
      const sg = z > 0 ? 1 : -1;
      if (sign === 0) sign = sg;
      else if (sign !== sg) return false;
    }
    for (let i = 0; i < pn; i++) {
      this.polyBuf[base++] = PROJ_X[i];
      this.polyBuf[base++] = PROJ_Y[i];
    }
    g[0] = sRaw; g[1] = s; g[2] = ox; g[3] = oy; g[4] = p0; g[5] = p1; g[6] = brx; g[7] = fax; g[8] = fay;
    g[9] = orgX; g[10] = orgY; g[11] = st.frx; g[12] = st.fry; g[13] = st.frz;
    for (let i = 0; i < pn; i++) { this.lastSrc[i] = SRC_X[i]; this.lastSrc[16 + i] = SRC_Y[i]; }
    this.lastSrcN = pn;
    this.lastPolyOff = out.polyOff;
    this.lastPolyN = pn;
    this.lastGeomValid = true;
    out.polyN = pn;
    out.clipRect = clipRect;
    out.maskQuads = maskQuads;
    const ck = st.c1 * 256 + (st.a1 & 255);
    let color = this.colorCache.get(ck);
    if (color === undefined) {
      if (this.colorCache.size > 4096) this.colorCache.clear();
      color = cssColor(st.c1, st.a1);
      this.colorCache.set(ck, color);
    }
    out.color = color;
    return true;
  }

  /**
   * Draws the supported lines of the frame on the strip canvas. Returns a per-line mask (1 = drawn on the canvas) or
   * null when the canvas is not used; the caller renders lines with mask 0 through the DOM. Supported lines must form a
   * contiguous prefix or suffix of the paint order so the single canvas can sit below or above the DOM lines.
   */
  draw(lines: readonly PreparedLine[], tMs: number, env: LineEnv): Uint8Array | null {
    if (!this.ctx) return null;
    if (lines.length === 0) { this.hide(); return null; }
    const n = lines.length;
    if (this.paints.length < n) {
      const old = this.paints.length;
      this.paints.length = n;
      for (let i = old; i < n; i++) this.paints[i] = { polyOff: 0, polyN: 0, clipRect: null, maskQuads: null, color: '' };
    }
    let pos = 0;
    let first = -1, last = -1, count = 0;
    for (let i = 0; i < n; i++) {
      const p = this.paints[i];
      p.polyOff = pos;
      if (this.prepareInto(lines[i], tMs, env, p)) {
        if (first === -1) first = i;
        last = i;
        count++;
        pos += p.polyN * 2;
      } else {
        p.polyN = 0; p.clipRect = null; p.maskQuads = null;
      }
    }
    if (count === 0) { this.hide(); return null; }
    // One canvas cannot interleave with DOM lines: supported lines must be a contiguous prefix/suffix (or all).
    if (last - first + 1 !== count) { this.hide(); return null; }
    const above = first > 0; // unsupported DOM lines before supported ones => canvas paints over them
    const ctx = this.show(env, above);
    if (this.mask.length < n) this.mask = new Uint8Array(n);
    const mask = this.mask;
    mask.fill(0, 0, n);
    for (let i = first; i <= last; i++) {
      const p = this.paints[i];
      if (p.polyN === 0 || (!p.maskQuads && !p.clipRect)) continue;
      mask[i] = 1;
      let paths = 0;
      ctx.beginPath();
      if (p.clipRect) {
        // Rect clip: use the exact same 0.25 bleed as the CSS path so narrow strips overlap; clip against the drawing.
        const [rx1, ry1, rx2, ry2] = p.clipRect;
        if (!(rx2 > rx1 && ry2 > ry1)) continue;
        const x1 = rx1 - BLEED, y1 = ry1 - BLEED, x2 = rx2 + BLEED, y2 = ry2 + BLEED;
        this.qvX[0] = x1; this.qvY[0] = y1; this.qvX[1] = x2; this.qvY[1] = y1;
        this.qvX[2] = x2; this.qvY[2] = y2; this.qvX[3] = x1; this.qvY[3] = y2;
        const out = clipQuad(this.qvX, this.qvY, p.polyN);
        if (out >= 3 && Math.abs(areaFlat(QA_X, QA_Y, out)) >= 1e-9) {
          ctx.moveTo(QA_X[0], QA_Y[0]);
          for (let j = 1; j < out; j++) ctx.lineTo(QA_X[j], QA_Y[j]);
          ctx.closePath();
          paths++;
        }
      } else {
        const quads = p.maskQuads!;
        for (let q = 0; q < quads.length; q += 8) {
          // A full layout unit of overlap keeps each fill's antialiased edge over its neighbour's opaque interior, so
          // adjacent strips never composite through to the background (the 0.25 bleed left periodic seam lines); the
          // projected drawing polygon still bounds the result so the silhouette is exact.
          const qx0 = quads[q] - BLEED, qy0 = quads[q + 1] - BLEED;
          const qx1 = quads[q + 2] + BLEED, qy1 = quads[q + 3] - BLEED;
          const qx2 = quads[q + 4] + BLEED, qy2 = quads[q + 5] + BLEED;
          const qx3 = quads[q + 6] - BLEED, qy3 = quads[q + 7] + BLEED;
          this.qvX[0] = qx0; this.qvY[0] = qy0; this.qvX[1] = qx1; this.qvY[1] = qy1;
          this.qvX[2] = qx2; this.qvY[2] = qy2; this.qvX[3] = qx3; this.qvY[3] = qy3;
          let a = (qx1 - qx0) * (qy2 - qy0) - (qy1 - qy0) * (qx2 - qx0) + (qx2 - qx0) * (qy3 - qy0) - (qy2 - qy0) * (qx3 - qx0);
          if (a < 0) {
            // Reverse the quad winding so the clipper (which expects positive area) sees it oriented the same way.
            this.qvX[1] = qx3; this.qvY[1] = qy3; this.qvX[3] = qx1; this.qvY[3] = qy1;
          }
          const out = clipQuad(this.qvX, this.qvY, p.polyN);
          if (out >= 3 && Math.abs(areaFlat(QA_X, QA_Y, out)) >= 1e-9) {
            ctx.moveTo(QA_X[0], QA_Y[0]);
            for (let j = 1; j < out; j++) ctx.lineTo(QA_X[j], QA_Y[j]);
            ctx.closePath();
            paths++;
          }
        }
      }
      if (paths > 0) {
        ctx.fillStyle = p.color;
        ctx.fill('nonzero');
      }
    }
    return mask;
  }

  destroy(): void {
    this.hide();
    this.canvas.remove();
  }
}
