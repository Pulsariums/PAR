import type { Size } from '../layout/Layout';
import type { Overlay } from '../render/Overlay';

import { Presenter } from './present';

export interface Slot {
  el: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  attached: boolean;
  dirty: boolean;
  /** Shows the run when the GPU batch drew all of it. */
  pic: Presenter;
}

export interface SlotProfile {
  stateChange(): void;
  drawOp(): void;
}

/**
 * The pool of canvas elements the canvas path draws into: one per run of consecutive canvas events, each as large as the stage
 * (layout size) with a device-resolution backing store, created on demand, attached at their z-order position, cleared and
 * detached when no run needs them.
 */
/** Side (px) of the warm-up canvas, and how long it stays on the page after its draws. */
const WARM_SIDE = 256;
const WARM_KEEP_MS = 1500;

export class Slots {
  private readonly list: Slot[] = [];
  private size = { w: 0, h: 0, f: 0 };
  private layout: Size = { width: 0, height: 0 };
  private profile: SlotProfile | null = null;
  /** Since the last `take`: canvases created, and canvases (re)inserted into the overlay or taken out of it (diagnostics). */
  made = 0;
  moved = 0;

  constructor(private readonly overlay: Overlay, readonly max: number) {}

  /** Called when a slot's 2D context comes back after a loss: the browser has restored a BLANK canvas, every remembered frame is stale. */
  onRestored: (() => void) | null = null;

  /** True when any pooled slot's 2D context is lost: its canvas holds no pixels, so nothing may be "skipped as already painted". */
  lost(): boolean {
    return this.list.some((s) => s.ctx.isContextLost?.() === true);
  }

  setProfile(profile: SlotProfile | null): void { this.profile = profile; }

  /** Device pixels per layout unit and the backing store's size in pixels. */
  get f(): number { return this.size.f; }
  get stagePx(): number { return this.size.w * this.size.h; }
  get width(): number { return this.size.w; }
  get height(): number { return this.size.h; }

  /** True when `resize` would refit the backing stores (which wipes their pixels). */
  needsResize(layout: Size, f: number): boolean {
    return Math.max(1, Math.round(layout.width * f)) !== this.size.w || Math.max(1, Math.round(layout.height * f)) !== this.size.h || f !== this.size.f;
  }

  /** Backing store size follows the stage: `f` = device pixels per layout unit. */
  resize(layout: Size, f: number): void {
    const w = Math.max(1, Math.round(layout.width * f));
    const h = Math.max(1, Math.round(layout.height * f));
    this.layout = layout;
    if (w === this.size.w && h === this.size.h && f === this.size.f) return;
    this.size = { w, h, f };
    for (const s of this.list) this.fit(s);
  }

  private fit(s: Slot): void {
    s.el.width = this.size.w;
    s.el.height = this.size.h;
    s.el.style.width = `${this.layout.width}px`;
    s.el.style.height = `${this.layout.height}px`;
    s.dirty = false;
  }

  private slot(i: number): Slot | null {
    if (i >= this.max) return null;
    while (this.list.length <= i) {
      const el = document.createElement('canvas');
      el.className = 'par-canvas';
      el.style.position = 'absolute';
      el.style.left = '0px';
      el.style.top = '0px';
      const ctx = el.getContext('2d');
      if (!ctx) return null;
      this.made++;
      const s = { el, ctx, attached: false, dirty: false, pic: new Presenter(this.overlay) };
      // A lost context paints into nothing; the restored one is a blank canvas that no remembered frame may claim to already show.
      el.addEventListener('contextlost', () => { s.dirty = false; });
      el.addEventListener('contextrestored', () => { s.dirty = false; this.onRestored?.(); });
      this.fit(s);
      this.list.push(s);
    }
    return this.list[i];
  }

  /** The cleared canvas of run `i`, attached at (`layer`, `index`) in the overlay. Null when there is no such canvas. */
  open(i: number, layer: number, index: number): CanvasRenderingContext2D | null {
    const s = this.slot(i);
    if (!s) return null;
    // A canvas nothing was drawn into since it was last cleared is not cleared again: a run the GPU batch shows whole leaves its 2D
    // canvas empty, and a clear per frame is still a GPU pass of the browser's rasteriser.
    if (s.dirty) {
      s.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.profile?.stateChange();
      s.ctx.clearRect(0, 0, s.el.width, s.el.height);
      this.profile?.drawOp();
    }
    s.dirty = true;
    const key = `${layer}:${index}`;
    if (!s.attached || s.el.dataset.parRun !== key) {
      this.moved++;
      s.el.remove();
      s.el.dataset.parRun = key;
      this.overlay.insert(s.el, layer, index);
      s.attached = true;
    }
    return s.ctx;
  }

  /**
   * Hands `fn` (the GPU program warm-up) a canvas of the stage's own kind: made like a slot and attached at the very back, so it has
   * the slots' pixel format, but never one of them. It leaves the page after `WARM_KEEP_MS`, once its draws have been rasterised.
   */
  warm(fn: (ctx: CanvasRenderingContext2D, show: (bmp: ImageBitmap) => void) => Promise<void>): void {
    if (this.size.w === 0 || typeof document === 'undefined') return;
    const el = document.createElement('canvas');
    el.className = 'par-warm';
    el.style.position = 'absolute';
    el.style.left = '0px';
    el.style.top = '0px';
    el.width = WARM_SIDE; el.height = WARM_SIDE;
    el.style.width = `${WARM_SIDE / Math.max(1, this.size.f)}px`;
    el.style.height = el.style.width;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    el.dataset.parRun = 'warm';
    this.overlay.insert(el, -1, -1);
    // The first run's own canvases are made now and used once, at the very back: the 2D canvas is cleared and its `bitmaprenderer`
    // shows the warm-up's picture. Made in the first frame of an opening instead, with the first picture handed over, they cost that
    // frame the copy shaders, the compositor's programs and a dozen shared images (14-20 ms of D3DCompile, then 6-8 ms, 2026-12-30).
    const first = this.slot(0);
    const KEY = '-1:-1';
    if (first && !first.attached) {
      first.el.dataset.parRun = KEY;
      this.overlay.insert(first.el, -1, -1);
      first.attached = true;
      first.ctx.clearRect(0, 0, first.el.width, first.el.height);
    }
    const show = (bmp: ImageBitmap): void => {
      if (!first || first.el.dataset.parRun !== KEY || !this.present(0, bmp, -1, -1)) bmp.close();
    };
    const drop = (): void => {
      el.remove(); el.width = 0; el.height = 0;
      // Still at the back (no frame has used it yet): it leaves the page until the first run opens it.
      if (first && first.el.dataset.parRun === KEY) { first.pic.detach(); first.el.remove(); first.attached = false; delete first.el.dataset.parRun; }
    };
    void fn(ctx, show).finally(() => setTimeout(drop, WARM_KEEP_MS));
  }

  /** Shows run `i` as the GPU batch's bitmap; false when it cannot (the caller lays it onto the 2D canvas). */
  present(i: number, bmp: ImageBitmap, layer: number, index: number): boolean {
    const s = this.list[i];
    return !!s && s.pic.show(bmp, s.el, layer, index, { w: this.size.w, h: this.size.h, cssW: this.layout.width, cssH: this.layout.height });
  }

  /** Run `i` drew nothing into its 2D canvas this frame (it was cleared when opened, or was already empty). */
  clean(i: number): void { const s = this.list[i]; if (s) s.dirty = false; }

  /** Run `i` drew in 2D (or nothing) this frame: its GPU bitmap goes. */
  unpresent(i: number): void { this.list[i]?.pic.hide(); }

  /** Clears and detaches the canvases from run `from` on (no run needs them). */
  closeFrom(from: number): void {
    for (let i = from; i < this.list.length; i++) {
      const s = this.list[i];
      if (s.dirty) {
        s.ctx.setTransform(1, 0, 0, 1, 0, 0);
        this.profile?.stateChange();
        s.ctx.clearRect(0, 0, s.el.width, s.el.height);
        this.profile?.drawOp();
        s.dirty = false;
      }
      if (s.attached) { this.moved++; s.el.remove(); s.attached = false; delete s.el.dataset.parRun; }
      s.pic.detach();
    }
  }

  /** Drops the canvases (the stage is gone or the renderer is destroyed). */
  destroy(): void {
    for (const s of this.list) { s.el.remove(); s.el.width = 0; s.el.height = 0; s.pic.destroy(); }
    this.list.length = 0;
  }
}
