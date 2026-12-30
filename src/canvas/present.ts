import type { Overlay } from '../render/Overlay';

/**
 * The run's picture when the GPU batch drew all of it: a `bitmaprenderer` canvas right above the run's 2D canvas (same z-order key,
 * inserted after it) that takes the batch's bitmap without a copy. The compositor shows it with the programs it uses for every
 * layer, so a frame never waits for a draw program of the browser's own rasteriser.
 */
export class Presenter {
  private el: HTMLCanvasElement | null = null;
  private ctx: ImageBitmapRenderingContext | null = null;
  private key = '';
  private shown = false;

  constructor(private readonly overlay: Overlay) {}

  /** False when this browser has no `bitmaprenderer` (the caller lays the bitmap onto the 2D canvas instead). */
  show(bmp: ImageBitmap, after: HTMLCanvasElement, layer: number, index: number, size: { w: number; h: number; cssW: number; cssH: number }): boolean {
    if (!this.el) {
      const el = document.createElement('canvas');
      el.className = 'par-canvas';
      el.style.position = 'absolute';
      el.style.left = '0px';
      el.style.top = '0px';
      const ctx = el.getContext('bitmaprenderer');
      if (!ctx) return false;
      this.el = el;
      this.ctx = ctx;
    }
    const el = this.el;
    if (el.width !== size.w || el.height !== size.h) { el.width = size.w; el.height = size.h; }
    el.style.width = `${size.cssW}px`;
    el.style.height = `${size.cssH}px`;
    const key = `${layer}:${index}`;
    if (!el.isConnected || this.key !== key || el.previousElementSibling !== after) {
      el.remove();
      this.overlay.insert(el, layer, index);
      if (el.previousElementSibling !== after) after.after(el);
      this.key = key;
    }
    this.ctx!.transferFromImageBitmap(bmp);
    this.shown = true;
    return true;
  }

  /** The run drew in 2D this frame (or nothing): the last bitmap goes. */
  hide(): void {
    if (!this.shown) return;
    this.ctx?.transferFromImageBitmap(null);
    this.shown = false;
  }

  detach(): void {
    this.hide();
    this.el?.remove();
    this.key = '';
  }

  destroy(): void {
    this.detach();
    if (this.el) { this.el.width = 0; this.el.height = 0; }
    this.el = null;
    this.ctx = null;
  }
}
