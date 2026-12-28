import { create, type FontSpec, type PARRenderer } from '../../../src/index';
import { drawCard } from '../player/testcard';

import { VirtualClock } from './clock';
import type { Variant } from './variants';

/**
 * The measured picture: a video (or the virtual video, a procedural card at the script's aspect) with PAR on top.
 * Every run builds a fresh renderer (`rebuild`), so no cache of an earlier run is warm and the same run gives the same work.
 */
export class Stage {
  readonly clock = new VirtualClock();
  par: PARRenderer | null = null;
  /** Frame rate PAR plans on: the video's (measured) or the virtual video's. */
  fps = 23.976;
  private text = '';
  private fonts: FontSpec[] = [];
  private lastCard = NaN;
  private raf = 0;
  /** While a comparison captures PAR's pixels the picture behind it is black. */
  private blank = false;

  constructor(readonly box: HTMLElement, readonly video: HTMLVideoElement, private readonly card: HTMLCanvasElement) {
    this.loop();
  }

  get hasVideo(): boolean { return !!this.video.getAttribute('src'); }
  get time(): number { return this.hasVideo ? this.video.currentTime : this.clock.time; }
  get playing(): boolean { return this.hasVideo ? !this.video.paused : this.clock.playing; }

  setScript(text: string): void { this.text = text; this.par?.setSubtitle(text); }
  setFonts(fonts: FontSpec[]): void { this.fonts = fonts; }

  setAspect(w: number, h: number): void { this.box.style.aspectRatio = `${w} / ${h}`; }

  setVideo(url: string | null): void {
    if (url) { this.video.src = url; this.video.hidden = false; this.card.hidden = true; } else {
      this.video.pause(); this.video.removeAttribute('src'); this.video.load(); this.video.hidden = true; this.card.hidden = false;
    }
  }

  /** Destroys the renderer and makes a new one with the variant; resolves when the script's fonts are loaded. */
  async rebuild(variant: Variant): Promise<PARRenderer> {
    this.par?.destroy();
    const g = globalThis as { __PAR_GL?: boolean };
    if (variant.gl === undefined) delete g.__PAR_GL; else g.__PAR_GL = variant.gl;
    const par = create({
      container: this.box, ...(this.hasVideo ? { video: this.video } : { clock: () => this.clock.time }),
      videoFps: this.fps, ...variant.options, fonts: this.fonts,
    });
    this.par = par;
    if (this.text) par.setSubtitle(this.text);
    await par.ready;
    return par;
  }

  async seek(t: number): Promise<void> {
    if (!this.hasVideo) { this.clock.seek(t); this.par?.renderAt(t); return; }
    if (Math.abs(this.video.currentTime - t) < 1e-3) return;
    await new Promise<void>((done) => {
      this.video.addEventListener('seeked', () => done(), { once: true });
      this.video.currentTime = t;
    });
  }

  play(): void { if (this.hasVideo) void this.video.play().catch(() => undefined); else this.clock.play(); }
  pause(): void { if (this.hasVideo) this.video.pause(); else this.clock.pause(); }

  /** Black picture behind PAR (for pixel comparison) or the video / virtual video again. */
  setBlank(on: boolean): void {
    this.blank = on;
    this.box.classList.toggle('blank', on);
    this.lastCard = NaN;
  }

  private loop = (): void => {
    if (!this.hasVideo && !this.blank) {
      const t = this.clock.time;
      const w = Math.max(320, Math.min(1280, Math.round(this.card.clientWidth * (window.devicePixelRatio || 1))));
      const h = Math.round(w * (this.box.clientHeight / Math.max(1, this.box.clientWidth)));
      if (this.card.width !== w || this.card.height !== h) { this.card.width = w; this.card.height = h; this.lastCard = NaN; }
      if (t !== this.lastCard) { drawCard(this.card, t); this.lastCard = t; }
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  destroy(): void { cancelAnimationFrame(this.raf); this.par?.destroy(); }
}
