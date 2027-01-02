import type { FpsOption } from '../types/options';

/** Capability-detected metadata from requestVideoFrameCallback. */
export interface VideoFrameMetadata {
  now: number;
  mediaTime: number;
  expectedDisplayTime?: number;
  presentationTime?: number;
  presentedFrames?: number;
  processingDuration?: number;
}

/** Receives the presented media time when known (requestVideoFrameCallback), else null. */
export type FrameCallback = (mediaTime: number | null, metadata?: VideoFrameMetadata) => void;

type VideoWithVfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number; expectedDisplayTime?: number; presentationTime?: number; presentedFrames?: number; processingDuration?: number }) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export const MIN_FPS = 10;
export const MAX_FPS = 200;

/**
 * Render loop. `'auto'`: one render per presented video frame (requestVideoFrameCallback) when
 * available, otherwise per display frame (requestAnimationFrame). A number caps the rate; it is
 * driven by rAF, so values above the display refresh rate are limited by the display.
 */
export class Scheduler {
  private running = false;
  private captureMetadata = false;
  private rafId = 0;
  private vfcId = 0;
  private last = -Infinity;
  private fps: FpsOption = 'auto';
  private video: VideoWithVfc | null = null;
  private errorLogged = false;
  /** Bumped on start/stop so a callback queued before the change can never render or schedule again. */
  private generation = 0;

  constructor(private readonly cb: FrameCallback) {}

  setMetadataCapture(enabled: boolean): void { this.captureMetadata = enabled; }

  /** Runs the frame callback; a throwing callback is reported once and never stops the loop. */
  private emit(mediaTime: number | null, metadata?: VideoFrameMetadata): void {
    try {
      this.cb(mediaTime, metadata);
    } catch (e) {
      if (!this.errorLogged) {
        this.errorLogged = true;
        try { console.error('PAR: frame callback failed', e); } catch { /* no console */ }
      }
    }
  }

  configure(fps: FpsOption, video: HTMLVideoElement | null): void {
    this.fps = fps;
    const wasRunning = this.running;
    this.stop();
    this.video = video;
    if (wasRunning) this.start();
  }

  get isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.generation++;
    this.last = -Infinity;
    this.schedule(this.generation);
  }

  stop(): void {
    this.running = false;
    this.generation++;
    if (this.rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
    if (this.vfcId && this.video?.cancelVideoFrameCallback) this.video.cancelVideoFrameCallback(this.vfcId);
    this.rafId = 0;
    this.vfcId = 0;
  }

  private schedule(gen: number): void {
    if (!this.running || gen !== this.generation) return;
    const v = this.video;
    if (this.fps === 'auto' && v && typeof v.requestVideoFrameCallback === 'function') {
      this.vfcId = v.requestVideoFrameCallback((now, meta) => {
        this.vfcId = 0;
        if (!this.running || gen !== this.generation) return;
        if (this.captureMetadata) {
          this.emit(meta.mediaTime, {
            now,
            mediaTime: meta.mediaTime,
            ...(meta.expectedDisplayTime === undefined ? {} : { expectedDisplayTime: meta.expectedDisplayTime }),
            ...(meta.presentationTime === undefined ? {} : { presentationTime: meta.presentationTime }),
            ...(meta.presentedFrames === undefined ? {} : { presentedFrames: meta.presentedFrames }),
            ...(meta.processingDuration === undefined ? {} : { processingDuration: meta.processingDuration }),
          });
        } else this.emit(meta.mediaTime);
        if (this.running && gen === this.generation) this.schedule(gen);
      });
      return;
    }
    if (typeof requestAnimationFrame !== 'function') return;
    this.rafId = requestAnimationFrame((now) => {
      this.rafId = 0;
      if (!this.running || gen !== this.generation) return;
      if (this.fps === 'auto') this.emit(null);
      else {
        const interval = 1000 / this.fps;
        const elapsed = now - this.last;
        if (elapsed >= interval - 0.5) {
          // Keep the phase so the average rate matches the target on any refresh rate.
          this.last = elapsed > interval * 4 ? now : now - (elapsed % interval);
          this.emit(null);
        }
      }
      if (this.running && gen === this.generation) this.schedule(gen);
    });
  }
}
