import type { Sprite } from '../raster';
import { Atlas } from './atlas';
import { hardware, program, scratch, type GL } from './glUtil';
import { ATLAS, F, LAYERS, MAX, SCR_H, SCR_W } from './limits';
import { BLUR_H_FS, BLUR_V_FS, BLUR_VS, COMP_FS, COMP_VS } from './shaders';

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
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }

  get pending(): boolean { return this.n > 0; }

  /**
   * Queues one sprite: `m` maps bitmap texels to stage device pixels (a b c d e f), `alpha` the opacity, `sx`/`sy` the gaussian
   * sigma in bitmap texels along x/y (0 = sharp). False: the batch cannot take it (the caller flushes and draws it in 2D).
   */
  add(sp: Sprite, m: ArrayLike<number>, alpha: number, sx: number, sy: number): boolean {
    if (this.n >= MAX) return false;
    const pl = this.atlas.place(sp, this.frame);
    if (!pl) return false;
    const o = this.n * F;
    let ex = 0, ey = 0, w = pl.w, h = pl.h;
    if (sx > 0 || sy > 0) {
      ex = Math.ceil(3 * sx); ey = Math.ceil(3 * sy);
      w += 2 * ex; h += 2 * ey;
      if (w + 1 > SCR_W || h + 1 > SCR_H) return false;
      if (this.sx + w + 1 > SCR_W) { this.sx = 0; this.sy += this.srow; this.srow = 0; }
      if (this.sy + h + 1 > SCR_H) return false;
      const b = this.nb * F;
      const B = this.blur;
      B[b] = pl.x; B[b + 1] = pl.y; B[b + 2] = pl.w; B[b + 3] = pl.h; B[b + 4] = this.sx; B[b + 5] = this.sy; B[b + 6] = w; B[b + 7] = h;
      B[b + 8] = sx; B[b + 9] = sy; B[b + 10] = pl.page;
      this.rect(o, this.sx, this.sy, w, h);
      this.comp[o + 11] = -1;
      this.sx += w + 1;
      this.srow = Math.max(this.srow, h + 1);
      this.nb++;
    } else {
      this.rect(o, pl.x, pl.y, w, h);
      this.comp[o + 11] = pl.page;
    }
    const a = m[0], b = m[1], c = m[2], d = m[3], e = m[4] - (a * ex + c * ey), f = m[5] - (b * ex + d * ey);
    this.comp[o + 4] = a; this.comp[o + 5] = b; this.comp[o + 6] = c; this.comp[o + 7] = d;
    this.comp[o + 8] = e; this.comp[o + 9] = f; this.comp[o + 10] = alpha;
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

  /** Composes the queued sprites and lays them onto `ctx` (its transform and opacity are reset). */
  flush(ctx: CanvasRenderingContext2D): void {
    if (this.n === 0) return;
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.inst);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    if (this.nb > 0) {
      gl.bufferData(gl.ARRAY_BUFFER, this.blur.subarray(0, this.nb * F), gl.STREAM_DRAW);
      this.layout([4, 4, 2, 1]);
      gl.viewport(0, 0, SCR_W, SCR_H);
      this.pass(this.ph, this.s1.fb, gl.TEXTURE_2D_ARRAY, this.atlas.tex, [1, 0], 1);
      // Second pass reads the slot it wrote: src := dst.
      for (let i = 0; i < this.nb; i++) this.blur.copyWithin(i * F, i * F + 4, i * F + 8);
      gl.bufferData(gl.ARRAY_BUFFER, this.blur.subarray(0, this.nb * F), gl.STREAM_DRAW);
      this.pass(this.pv, this.s2.fb, gl.TEXTURE_2D, this.s1.tex, [0, 1], 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.pc);
    gl.bufferData(gl.ARRAY_BUFFER, this.comp.subarray(0, this.n * F), gl.STREAM_DRAW);
    this.layout([4, 4, 4]);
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
    const W = this.canvas.width, H = this.canvas.height;
    const x0 = Math.max(0, Math.floor(this.x0)), y0 = Math.max(0, Math.floor(this.y0));
    const x1 = Math.min(W, Math.ceil(this.x1)), y1 = Math.min(H, Math.ceil(this.y1));
    if (x1 > x0 && y1 > y0) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(this.canvas, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
    }
    this.n = this.nb = this.sx = this.sy = this.srow = 0;
    this.x0 = this.y0 = Infinity;
    this.x1 = this.y1 = -Infinity;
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
