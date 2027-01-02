import { create, type FontSpec, type PARRenderer, type SubtitleSource } from '../../../src/index';
import { drawCard } from '../player/testcard';

import { VirtualClock } from './clock';
import type { Variant } from './variants';

/** The virtual video: a picture of fixed resolution that changes only on its own frame boundaries, like a decoded video. */
export interface VirtualVideo { width: number; height: number; fps: number }

/**
 * The measured picture: a video file or the virtual video, with PAR on top. Every run builds a fresh renderer (`rebuild`),
 * so no cache of an earlier run is warm and the same run gives the same work.
 */
export class Stage {
  readonly clock = new VirtualClock();
  par: PARRenderer | null = null;
  /** Frame rate PAR plans on: the video's (measured) or the virtual video's. */
  fps = 23.976;
  virtual: VirtualVideo = { width: 1920, height: 1080, fps: 23.976 };
  private subtitle: SubtitleSource | null = null;
  private owned: SubtitleSource | null = null;
  private pendingClose: SubtitleSource | null = null;
  private fonts: FontSpec[] = [];
  private shownFrame = -1;
  /** Media time of the picture on screen now: the virtual frame drawn last, or the video's last presented frame. */
  frameMedia = 0;
  private raf = 0;
  /** While a comparison captures PAR's pixels the picture behind it is black. */
  private blank = false;
  private fallbackDuration = 0;

  constructor(readonly box: HTMLElement, readonly video: HTMLVideoElement, private readonly card: HTMLCanvasElement) {
    const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, m: { mediaTime: number }) => void) => number };
    const onFrame = (_now: number, m: { mediaTime: number }): void => { this.frameMedia = m.mediaTime; v.requestVideoFrameCallback!(onFrame); };
    v.requestVideoFrameCallback?.(onFrame);
    this.loop();
  }

  get hasVideo(): boolean { return !!this.video.getAttribute('src'); }
  get time(): number { return this.hasVideo ? this.video.currentTime : this.clock.time; }
  get playing(): boolean { return this.hasVideo ? !this.video.paused : this.clock.playing; }
  /** Seconds on the timeline: the video's duration when known, else the duration set from the script. 0 when unknown. */
  get duration(): number {
    if (this.hasVideo) {
      const d = this.video.duration;
      if (Number.isFinite(d) && d > 0) return d;
    }
    return this.fallbackDuration;
  }

  /** Duration of the subtitle's timeline, used for the virtual video and as a fallback while a video's own duration is unknown. */
  setDuration(seconds: number): void { this.fallbackDuration = Number.isFinite(seconds) && seconds > 0 ? seconds : 0; }

  /**
   * The subtitle is a windowed worker source, the same path the player uses; its file is never read or parsed on the
   * page's thread. Each rebuild gets a facade whose `close` is a no-op so destroying the old renderer keeps the shared
   * source open; Stage closes the real source once the replacement renderer is built.
   */
  setSource(source: SubtitleSource | null): void {
    if (this.pendingClose) { this.pendingClose.close?.(); this.pendingClose = null; }
    this.pendingClose = this.owned;
    this.owned = source;
    this.subtitle = source ? this.keepOpen(source) : null;
  }
  private keepOpen(source: SubtitleSource): SubtitleSource {
    return {
      kind: source.kind,
      get script() { return source.script; },
      get duration() { return source.duration; },
      get eventCount() { return source.eventCount; },
      ...(source.supportsCoalesce ? { supportsCoalesce: true } : {}),
      readWindow: (t0, t1, signal, opts) => source.readWindow(t0, t1, signal, opts),
      ...(source.prefetch ? { prefetch: (t0: number, t1: number) => source.prefetch!(t0, t1) } : {}),
      ...(source.fontSection ? { fontSection: () => source.fontSection!() } : {}),
      ...(source.stats ? { stats: () => source.stats!() } : {}),
      close: () => undefined,
    };
  }
  setFonts(fonts: FontSpec[]): void { this.fonts = fonts; }

  setAspect(w: number, h: number): void { this.box.style.aspectRatio = `${w} / ${h}`; }

  /** Uses the virtual video with this resolution and frame rate. */
  setVirtual(v: VirtualVideo): void {
    this.virtual = v;
    this.fps = v.fps;
    this.card.width = v.width; this.card.height = v.height;
    this.shownFrame = -1;
    if (!this.hasVideo) this.setAspect(v.width, v.height);
  }

  setVideo(url: string | null): void {
    if (url) { this.video.src = url; this.video.hidden = false; this.card.hidden = true; } else {
      this.video.pause(); this.video.removeAttribute('src'); this.video.load(); this.video.hidden = true; this.card.hidden = false;
    }
  }

  /** Destroys the renderer and makes a new one with the variant; resolves when the script's fonts are loaded. */
  async rebuild(variant: Variant): Promise<PARRenderer> {
    this.par?.destroy();
    if (this.pendingClose) { this.pendingClose.close?.(); this.pendingClose = null; }
    const g = globalThis as { __PAR_GL?: boolean };
    if (variant.gl === undefined) delete g.__PAR_GL; else g.__PAR_GL = variant.gl;
    const par = create({
      container: this.box, ...(this.hasVideo ? { video: this.video } : { clock: () => this.clock.time }),
      videoFps: this.fps, ...variant.options, fonts: this.fonts,
    });
    this.par = par;
    if (this.subtitle) par.setSubtitle(this.subtitle);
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
    this.shownFrame = -1;
  }

  /** The virtual video presents a new picture only when its frame index changes, at its own resolution. */
  private loop = (): void => {
    if (!this.hasVideo) {
      const f = Math.floor(this.clock.time * this.virtual.fps + 1e-6);
      if (f !== this.shownFrame) {
        this.shownFrame = f;
        this.frameMedia = f / this.virtual.fps;
        if (!this.blank) drawCard(this.card, this.frameMedia);
      }
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.par?.destroy();
    this.pendingClose?.close?.(); this.pendingClose = null;
    this.owned?.close?.(); this.owned = null;
  }
}
