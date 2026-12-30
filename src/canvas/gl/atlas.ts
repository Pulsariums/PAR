import type { Sprite } from '../raster';

/** Where a sprite's bitmap sits in the atlas: layer `page`, texels (x, y, w, h). A 1-texel transparent gutter surrounds it. */
export interface Place { page: number; x: number; y: number; w: number; h: number }

interface Page { x: number; y: number; row: number; used: number; sprites: Sprite[] }

/**
 * Sprite bitmaps as texels of a WebGL2 texture array, uploaded once per sprite and reused every frame it is drawn. Pages are filled
 * row by row; when none has room, the page least recently drawn from is cleared and refilled (never one the current frame uses:
 * then `place` answers null and the sprite is drawn by the 2D path).
 */
export class Atlas {
  readonly tex: WebGLTexture;
  private readonly pages: Page[] = [];
  private readonly at = new Map<Sprite, Place>();
  private readonly fb: WebGLFramebuffer;
  /** Since the last `take`: sprites uploaded (`pre` of them ahead of their frame), their texels, pages cleared to make room. */
  ups = 0;
  pre = 0;
  upPx = 0;
  resets = 0;

  constructor(private readonly gl: WebGL2RenderingContext, readonly size: number, readonly layers: number) {
    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, size, size, layers);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    for (let i = 0; i < layers; i++) this.pages.push({ x: 0, y: 0, row: 0, used: -1, sprites: [] });
    this.fb = gl.createFramebuffer()!;
  }

  /** The sprite's texels, uploading it first if needed; `frame` marks the page as in use. Null: it does not fit now. */
  place(sp: Sprite, frame: number): Place | null {
    const had = this.at.get(sp);
    if (had) { this.pages[had.page].used = frame; return had; }
    const w = sp.w + 2, h = sp.h + 2;
    if (w > this.size || h > this.size) return null;
    let page = this.pages.findIndex((p) => this.fits(p, w, h));
    if (page < 0) {
      let lru = -1;
      for (let i = 0; i < this.pages.length; i++) if (this.pages[i].used < frame && (lru < 0 || this.pages[i].used < this.pages[lru].used)) lru = i;
      if (lru < 0) return null;
      this.reset(lru);
      page = lru;
    }
    return this.put(sp, page, w, h, frame);
  }

  /**
   * Uploads a sprite drawn soon, ahead of its frame: into free room, or a page no frame drew from in the last `staleFrames` frames
   * (cleared). The page keeps its draw stamp. False when there is no such room: the sprite is uploaded when drawn, as before.
   */
  preload(sp: Sprite, frame: number, staleFrames: number): boolean {
    if (this.at.has(sp)) return true;
    const w = sp.w + 2, h = sp.h + 2;
    if (w > this.size || h > this.size) return true;
    let page = this.pages.findIndex((p) => this.fits(p, w, h));
    if (page < 0) {
      let lru = -1;
      for (let i = 0; i < this.pages.length; i++) if (this.pages[i].used < frame - staleFrames && (lru < 0 || this.pages[i].used < this.pages[lru].used)) lru = i;
      if (lru < 0) return false;
      this.reset(lru);
      page = lru;
    }
    this.pre++;
    this.put(sp, page, w, h, this.pages[page].used);
    return true;
  }

  private put(sp: Sprite, page: number, w: number, h: number, frame: number): Place {
    const p = this.pages[page];
    if (p.x + w > this.size) { p.x = 0; p.y += p.row; p.row = 0; }
    const pl = { page, x: p.x + 1, y: p.y + 1, w: sp.w, h: sp.h };
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex);
    this.ups++; this.upPx += sp.w * sp.h;
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, pl.x, pl.y, page, sp.w, sp.h, 1, gl.RGBA, gl.UNSIGNED_BYTE, sp.canvas as TexImageSource);
    p.x += w;
    p.row = Math.max(p.row, h);
    p.used = frame;
    p.sprites.push(sp);
    this.at.set(sp, pl);
    return pl;
  }

  private fits(p: Page, w: number, h: number): boolean {
    if (p.x + w <= this.size && p.y + Math.max(p.row, h) <= this.size) return true;
    return p.y + p.row + h <= this.size && w <= this.size;
  }

  /** Empties a page: its sprites are forgotten (uploaded again when next drawn) and its texels cleared, gutters included. */
  private reset(i: number): void {
    const p = this.pages[i];
    this.resets++;
    for (const sp of p.sprites) this.at.delete(sp);
    p.sprites = [];
    p.x = p.y = p.row = 0;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.tex, 0, i);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Forget everything (context restored, stage rescaled). */
  clear(): void { for (let i = 0; i < this.pages.length; i++) if (this.pages[i].sprites.length) this.reset(i); }
}
