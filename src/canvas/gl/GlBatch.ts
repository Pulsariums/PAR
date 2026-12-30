import type { Sprite } from '../raster';
import { Atlas } from './atlas';
import { hardware, program, scratch, type GL } from './glUtil';
import { ATLAS, DOWN, F, LAYERS, MAX, SCR_H, SCR_W } from './limits';

/** Test hooks (measurement only): `__PAR_GLSHARP` drops the blur passes, `__PAR_NOCOMP` leaves the batch's result off the stage. */
/** A page no frame drew from in this many frames may be cleared for sprites uploaded ahead of their frame. */
const PRELOAD_STALE_FRAMES = 60;

const hook = {
  get sharp(): boolean { return (globalThis as { __PAR_GLSHARP?: boolean }).__PAR_GLSHARP === true; },
  get nocomp(): boolean { return (globalThis as { __PAR_NOCOMP?: boolean }).__PAR_NOCOMP === true; },
};
import { BLUR_H_FS, BLUR_V_FS, BLUR_VS, COMP_FS, COMP_VS, MAX_TAPS } from './shaders';

/**
 * Consecutive sprite draws of a run composed on the GPU: every sprite once in a texture atlas, every draw-time `\blur` as two passes
 * of an exact gaussian over all the batch's blurred sprites at once (each with its own sigma), and the whole batch as ONE instanced
 * draw in the run's order with premultiplied source-over, into a stage-sized WebGL canvas that `flush` lays onto the run's 2D canvas
 * with one `drawImage`. Source-over is associative, so composing the batch apart and laying it on gives the pixels of drawing its
 * items one by one. Anything the batch cannot take (a clip, a shear, a sprite too large) is drawn by the 2D path after a flush.
 */
export class GlBatch {
  readonly canvas: OffscreenCanvas;
  private readonly gl: GL;
  private readonly atlas: Atlas;
  private readonly s1: { tex: WebGLTexture; fb: WebGLFramebuffer };
  private readonly s2: { tex: WebGLTexture; fb: WebGLFramebuffer };
  private readonly ph: WebGLProgram;
  private readonly pv: WebGLProgram;
  private readonly pc: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly inst: WebGLBuffer;
  private readonly loc = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private readonly comp = new Float32Array(MAX * F);
  private readonly blur = new Float32Array(MAX * F);
  private n = 0;
  private nb = 0;
  /** Scratch packing of the batch's blurred slots. */
  private sx = 0;
  private sy = 0;
  private srow = 0;
  private x0 = Infinity;
  private y0 = Infinity;
  private x1 = -Infinity;
  private y1 = -Infinity;
  private frame = 0;
  /** Items drawn through the GPU in the last frame (diagnostics). */
  drawn = 0;
  /** Texel reads of the blur passes since the last `uploads` call (diagnostics). */
  taps = 0;

  static create(): GlBatch | null {
    const flag = (globalThis as { __PAR_GL?: boolean }).__PAR_GL;
    if (flag === false || typeof OffscreenCanvas === 'undefined') return null;
    try {
      const canvas = new OffscreenCanvas(1, 1);
      const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, antialias: false, alpha: true, depth: false, stencil: false });
      if (!gl || (flag !== true && !hardware(gl))) return null;
      return new GlBatch(canvas, gl);
    } catch { return null; }
  }

  private constructor(canvas: OffscreenCanvas, gl: GL) {
    this.canvas = canvas;
    this.gl = gl;
    this.atlas = new Atlas(gl, ATLAS, LAYERS);
    this.s1 = scratch(gl);
    this.s2 = scratch(gl);
    this.ph = program(gl, BLUR_VS, BLUR_H_FS);
    this.pv = program(gl, BLUR_VS, BLUR_V_FS);
    this.pc = program(gl, COMP_VS, COMP_FS);
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.inst = gl.createBuffer()!;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }

  get lost(): boolean { return this.gl.isContextLost(); }

  /** A new frame: the atlas may evict pages the previous frames used, never this one's. */
  begin(w: number, h: number): void {
    this.frame++;
    this.drawn = 0;
    this.parts = 0;
    this.kept = false;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }

  get pending(): boolean { return this.n > 0 || this.kept; }

  /**
   * Uploads sprites that landed ahead of their frame into the atlas, oldest first, up to `maxPx` texels and `maxCount` sprites, so
   * the frame a scene starts in does not upload them all (224 uploads in one frame held its present 44 ms on an RTX 4060 laptop,
   * 2026-12-30). Uploaded or no longer drawable entries leave the queue. Answers the texels uploaded.
   */
  preload(queue: Sprite[], maxPx: number, maxCount: number): number {
    let px = 0, n = 0, k = 0;
    for (; k < queue.length && px < maxPx && n < maxCount; k++) {
      const sp = queue[k];
      const c = sp.canvas as { width: number };
      if (!c || c.width === 0 || sp.w === 0) continue;
      if (!this.atlas.preload(sp, this.frame, PRELOAD_STALE_FRAMES)) break;
      px += sp.w * sp.h;
      n++;
    }
    queue.splice(0, k);
    if (n > 0) this.unsent = true;
    return px;
  }

  /** Uploads made ahead that WebGL still holds: it keeps commands until something shows the canvas. */
  private unsent = false;

  /**
   * Sends uploads made ahead to the GPU (once per call, so at most once per display frame from the caller): otherwise they would all
   * run in the frame that first presents (1208 of them in one frame, 2026-12-30). A flush per upload batch sent tens per frame.
   */
  sendUploads(): void {
    if (!this.unsent) return;
    this.unsent = false;
    this.gl.flush();
  }

  /** Atlas uploads since the last call (diagnostics). */
  uploads(): { ups: number; upPx: number; resets: number; taps: number; pre: number } {
    const a = this.atlas, r = { ups: a.ups, upPx: a.upPx, resets: a.resets, taps: this.taps, pre: a.pre };
    this.taps = 0;
    a.ups = a.upPx = a.resets = a.pre = 0;
    return r;
  }

  /**
   * Queues one sprite: `m` maps bitmap texels to stage device pixels (a b c d e f), `alpha` the opacity, `sx`/`sy` the gaussian
   * sigma in bitmap texels along x/y (0 = sharp). False: the batch cannot take it (the caller flushes and draws it in 2D).
   */
  add(sp: Sprite, m: ArrayLike<number>, alpha: number, sx: number, sy: number, clip: ArrayLike<number> | null = null): boolean {
    if (hook.sharp) { sx = 0; sy = 0; }
    const r = this.take(sp, m, alpha, sx, sy, clip);
    if (r === true) return true;
    // Out of room in this batch (instances, atlas pages this frame drew from, blur scratch): what is queued is composed onto the
    // canvas now, the room is free again, and the sprite goes into the next part. Only a sprite too large for any batch is refused.
    if (r !== 'room' || this.n === 0) { this.refused = r === 'room' ? 'room' : r; return false; }
    this.compose();
    this.parts++;
    this.clearParts();
    this.frame++;
    const again = this.take(sp, m, alpha, sx, sy, clip);
    if (again === true) return true;
    this.refused = again;
    return false;
  }

  /** Why the last `add` answered false (diagnostics): 'big' (bitmap above an atlas page), 'taps', 'scratch' (blur wider than the scratch), 'room'. */
  refused = '';
  /** Batches composed onto the canvas before the last one since `begin` (diagnostics). */
  parts = 0;
  /** The canvas already holds composed parts: the next compose draws over them instead of clearing. */
  private kept = false;

  private take(sp: Sprite, m: ArrayLike<number>, alpha: number, sx: number, sy: number, clip: ArrayLike<number> | null): true | 'room' | 'big' | 'taps' | 'scratch' {
    if (this.n >= MAX) return 'room';
    if (sp.w + 2 > ATLAS || sp.h + 2 > ATLAS) return 'big';
    const pl = this.atlas.place(sp, this.frame);
    if (!pl) return 'room';
    const o = this.n * F;
    let ex = 0, ey = 0, w = pl.w, h = pl.h, kx = 1, ky = 1;
    if (sx > 0 || sy > 0) {
      ex = Math.ceil(3 * sx); ey = Math.ceil(3 * sy);
      if (2 * ex + 2 > MAX_TAPS || 2 * ey + 2 > MAX_TAPS) return 'taps';
      w += 2 * ex; h += 2 * ey;
      // A wide gaussian is smooth at the scale of `DOWN` texels per sigma: it is computed on every k-th texel along each axis
      // (from all the source texels its taps reach, so nothing is skipped) and the composite's bilinear read fills in between.
      kx = Math.max(1, Math.floor(sx / DOWN)); ky = Math.max(1, Math.floor(sy / DOWN));
      const wd = Math.ceil(w / kx), hd = Math.ceil(h / ky);
      if (wd + 1 > SCR_W || h + 1 > SCR_H) return 'scratch';
      if (this.sx + wd + 1 > SCR_W) { this.sx = 0; this.sy += this.srow; this.srow = 0; }
      if (this.sy + h + 1 > SCR_H) return 'room';
      const b = this.nb * F;
      const B = this.blur;
      B[b] = pl.x; B[b + 1] = pl.y; B[b + 2] = pl.w; B[b + 3] = pl.h; B[b + 4] = this.sx; B[b + 5] = this.sy; B[b + 6] = wd; B[b + 7] = h;
      B[b + 8] = sx; B[b + 9] = sy; B[b + 10] = pl.page; B[b + 11] = kx * 4096 + ky;
      this.rect(o, this.sx, this.sy, wd, hd);
      this.comp[o + 11] = -1;
      this.sx += wd + 1;
      this.srow = Math.max(this.srow, h + 1);
      this.nb++;
      this.taps += wd * h * (2 * ex + 2) + wd * hd * (2 * ey + 2);
      w = wd; h = hd;
    } else {
      this.rect(o, pl.x, pl.y, w, h);
      this.comp[o + 11] = pl.page;
    }
    const e = m[4] - (m[0] * ex + m[2] * ey), f = m[5] - (m[1] * ex + m[3] * ey);
    const a = m[0] * kx, b = m[1] * kx, c = m[2] * ky, d = m[3] * ky;
    this.comp[o + 4] = a; this.comp[o + 5] = b; this.comp[o + 6] = c; this.comp[o + 7] = d;
    this.comp[o + 8] = e; this.comp[o + 9] = f; this.comp[o + 10] = alpha;
    // Device-space clip rectangle (x0, y0, x1, y1): pixels whose centre falls outside are dropped, as libass cuts a rect clip.
    if (clip) { this.comp[o + 12] = clip[0]; this.comp[o + 13] = clip[1]; this.comp[o + 14] = clip[2]; this.comp[o + 15] = clip[3]; }
    else { this.comp[o + 12] = -1e9; this.comp[o + 13] = -1e9; this.comp[o + 14] = 1e9; this.comp[o + 15] = 1e9; }
    this.grow(e, f);
    this.grow(a * w + e, b * w + f);
    this.grow(c * h + e, d * h + f);
    this.grow(a * w + c * h + e, b * w + d * h + f);
    this.n++;
    this.drawn++;
    return true;
  }

  private rect(o: number, x: number, y: number, w: number, h: number): void {
    const C = this.comp;
    C[o] = x; C[o + 1] = y; C[o + 2] = w; C[o + 3] = h;
  }

  private grow(X: number, Y: number): void {
    if (X < this.x0) this.x0 = X;
    if (X > this.x1) this.x1 = X;
    if (Y < this.y0) this.y0 = Y;
    if (Y > this.y1) this.y1 = Y;
  }

  /** Calls of `flush` (any 2D draw of a run is preceded by one): a run that saw none can be shown by `present`. */
  flushes = 0;

  /** Composes the queued sprites and lays them onto `ctx` (its transform and opacity are reset). */
  flush(ctx: CanvasRenderingContext2D): void {
    this.flushes++;
    if (this.n === 0 && !this.kept) return;
    if (this.n > 0) this.compose();
    const W = this.canvas.width, H = this.canvas.height;
    const x0 = Math.max(0, Math.floor(this.x0)), y0 = Math.max(0, Math.floor(this.y0));
    const x1 = Math.min(W, Math.ceil(this.x1)), y1 = Math.min(H, Math.ceil(this.y1));
    if (x1 > x0 && y1 > y0 && !hook.nocomp) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(this.canvas, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
    }
    this.clearQueue();
  }

  /**
   * Composes the queued sprites into a stage-sized bitmap handed over whole (no copy): shown by a `bitmaprenderer` canvas, the
   * compositor puts it on screen with its own fixed programs. A `drawImage` into a 2D canvas instead is a draw of the browser's
   * rasteriser, whose GPU programs it builds the first time each variant shows (an Edge trace on an RTX 4060, 2026-12-30). Null
   * when nothing is queued.
   */
  present(): ImageBitmap | null {
    if (this.n === 0 && !this.kept) return null;
    if (this.n > 0) this.compose();
    this.clearQueue();
    return this.canvas.transferToImageBitmap();
  }

  private clearQueue(): void {
    this.clearParts();
    this.kept = false;
    this.x0 = this.y0 = Infinity;
    this.x1 = this.y1 = -Infinity;
  }

  /** Empties the queue after a part was composed; the canvas keeps it (`kept`), and the bounds keep growing over all parts. */
  private clearParts(): void {
    this.n = this.nb = this.sx = this.sy = this.srow = 0;
    this.kept = true;
  }

  private compose(): void {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    if (this.nb > 0) {
      gl.bufferData(gl.ARRAY_BUFFER, this.blur.subarray(0, this.nb * F), gl.STREAM_DRAW);
      this.layout([4, 4, 2, 2]);
      gl.viewport(0, 0, SCR_W, SCR_H);
      this.pass(this.ph, this.s1.fb, gl.TEXTURE_2D_ARRAY, this.atlas.tex, [1, 0], 1);
      // Second pass reads the slot it wrote (src := dst, every k-th column by every row) and writes every k-th row of it.
      for (let i = 0; i < this.nb; i++) {
        const o = i * F, B = this.blur;
        B[o] = B[o + 4]; B[o + 1] = B[o + 5]; B[o + 2] = B[o + 6]; B[o + 3] = B[o + 7];
        B[o + 7] = Math.ceil(B[o + 7] / (B[o + 11] % 4096));
      }
      gl.bufferData(gl.ARRAY_BUFFER, this.blur.subarray(0, this.nb * F), gl.STREAM_DRAW);
      this.pass(this.pv, this.s2.fb, gl.TEXTURE_2D, this.s1.tex, [0, 1], 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    if (!this.kept) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.useProgram(this.pc);
    gl.bufferData(gl.ARRAY_BUFFER, this.comp.subarray(0, this.n * F), gl.STREAM_DRAW);
    this.layout([4, 4, 4, 4]);
    gl.uniform2f(this.u(this.pc, 'vp'), this.canvas.width, this.canvas.height);
    gl.uniform2f(this.u(this.pc, 'asz'), ATLAS, ATLAS);
    gl.uniform2f(this.u(this.pc, 'bsz'), SCR_W, SCR_H);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlas.tex);
    gl.uniform1i(this.u(this.pc, 'atlas'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.s2.tex);
    gl.uniform1i(this.u(this.pc, 'blurred'), 1);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n);
    gl.activeTexture(gl.TEXTURE0);
  }

  private u(p: WebGLProgram, name: string): WebGLUniformLocation | null {
    let m = this.loc.get(p);
    if (!m) this.loc.set(p, (m = new Map()));
    if (!m.has(name)) m.set(name, this.gl.getUniformLocation(p, name));
    return m.get(name)!;
  }

  private pass(p: WebGLProgram, fb: WebGLFramebuffer, target: number, tex: WebGLTexture, dir: [number, number], hoff: number): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(target, tex);
    gl.uniform1i(this.u(p, 't'), 0);
    gl.uniform2f(this.u(p, 'tsz'), SCR_W, SCR_H);
    gl.uniform2f(this.u(p, 'dir'), dir[0], dir[1]);
    gl.uniform1i(this.u(p, 'hoff'), hoff);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.nb);
  }

  /** Per-instance float attributes 1.. of the given sizes, packed in `F` floats. */
  private layout(sizes: number[]): void {
    const gl = this.gl;
    let off = 0;
    sizes.forEach((n, i) => {
      gl.enableVertexAttribArray(i + 1);
      gl.vertexAttribPointer(i + 1, n, gl.FLOAT, false, F * 4, off);
      gl.vertexAttribDivisor(i + 1, 1);
      off += n * 4;
    });
    for (let i = sizes.length + 1; i <= 4; i++) gl.disableVertexAttribArray(i);
  }

  /** Forget the atlas (stage rescaled: every sprite is rebuilt at the new scale). */
  reset(): void { this.atlas.clear(); }
}
