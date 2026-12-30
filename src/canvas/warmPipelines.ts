import type { GlBatch } from './gl/GlBatch';
import type { Sprite } from './raster';

/**
 * The browser's GPU rasteriser (Skia Graphite on Chrome and Edge) builds a GPU program the first time a kind of draw appears on a
 * kind of canvas: a bitmap under a rotation, under a path clip, through a blur of a new kernel class, with a colour filter, text.
 * On an RTX 4060 laptop each took 20 to 60 ms while the frame waited for it, and an opening's first effects needed 13 to 37 of them
 * (Edge trace, 2026-12-29). Programs belong to the target's pixel format (the stage canvases are BGRA8 there, a canvas that is not
 * shown is not), so this draws every kind of draw the canvas path makes into a canvas of the stage's own kind when the stage gets
 * its size, before playback: from a bitmap whose pixels are 1/255 grey, so nothing shows.
 */

/** Blur widths (device px) across the rasteriser's kernel classes (1D 4/8/12/16, 2D 12/28 and its downscaled path). */
const SIGMAS = [0.4, 0.8, 1.2, 1.6, 2, 2.5, 3, 4, 5, 6, 8];
/** Text sizes (px) across its glyph paths: small and large atlas glyphs, glyphs drawn as paths. */
const SIZES = [12, 48, 160, 420];

type Ctx = CanvasRenderingContext2D;

const bitmapDraws = (ctx: Ctx, src: CanvasImageSource, w: number, h: number): void => {
  const variants: Array<[number, number, number, number, number, number]> = [
    [1, 0, 0, 1, 2, 2], [2.3, 0, 0, 2.3, 2, 2], [0.4, 0, 0, 0.4, 2, 2], [1.6, 0.4, -0.4, 1.6, 20, 2], [1, 0, 0.3, 1, 2, 2],
  ];
  for (const alpha of [1, 0.5]) {
    ctx.globalAlpha = alpha;
    for (const m of variants) { ctx.setTransform(...m); ctx.drawImage(src, 0, 0, w, h, 0, 0, w, h); }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.save(); ctx.beginPath(); ctx.rect(1, 1, 40, 30); ctx.clip(); ctx.drawImage(src, 0, 0, w, h, 0, 0, w * 2, h * 2); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.moveTo(2, 2); ctx.bezierCurveTo(50, 0, 60, 40, 10, 50); ctx.lineTo(0, 25); ctx.closePath(); ctx.clip();
    ctx.drawImage(src, 0, 0, w, h, 0, 0, w * 2, h * 2);
    ctx.setTransform(1.2, 0.3, -0.3, 1.2, 10, 0); ctx.drawImage(src, 0, 0, w, h, 0, 0, w, h); ctx.restore();
    for (const s of SIGMAS) {
      for (const rot of [false, true]) {
        ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.beginPath(); ctx.rect(0, 0, 60, 60); ctx.clip(); ctx.filter = `blur(${s}px)`;
        if (rot) ctx.setTransform(1.3, 0.5, -0.5, 1.3, 20, 4); else ctx.setTransform(1.5, 0, 0, 1.5, 4, 4);
        ctx.drawImage(src, 0, 0, w, h, 0, 0, w, h); ctx.restore();
      }
    }
  }
};

const textDraws = (ctx: Ctx): void => {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.lineJoin = 'round';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = 'rgba(1,1,1,0.004)';
  ctx.strokeStyle = 'rgba(1,1,1,0.004)';
  for (const alpha of [1, 0.5]) {
    ctx.globalAlpha = alpha;
    for (const size of SIZES) {
      ctx.font = `${size}px sans-serif`;
      ctx.lineWidth = Math.max(1, size / 12);
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, 60, 60); ctx.clip();
      ctx.strokeText('Ag', 2, 40);
      ctx.fillText('Ag', 2, 40);
      for (const s of [1, 3, 8, 24]) { ctx.filter = `blur(${s}px)`; ctx.fillText('Ag', 2, 40); ctx.strokeText('Ag', 2, 40); }
      ctx.restore();
    }
  }
};

/** The WebGL batch's own programs: ANGLE on Direct3D builds the final shader at the first draw that uses it. */
const glDraws = (gl: GlBatch, bmp: ImageBitmap, ctx: Ctx, side: [number, number], stage: [number, number], show: (b: ImageBitmap) => void): void => {
  const sp: Sprite = { canvas: bmp, w: bmp.width, h: bmp.height, boxW: 0, ox: 0, oy: 0, bytes: 0 };
  const m = [1, 0, 0, 1, 4, 4];
  const queue = (): void => {
    gl.add(sp, m, 1, 0, 0);
    gl.add(sp, m, 0.5, 2, 2);
    gl.add(sp, m, 0.5, 12, 9);
  };
  gl.begin(side[0], side[1]);
  queue();
  gl.flush(ctx);
  // The same draws handed over as a stage-sized picture, as a run the batch draws whole is shown.
  // Three pictures: the browser keeps a few drawing buffers of a WebGL canvas that hands its pictures over, made the first times.
  gl.begin(stage[0], stage[1]);
  for (let i = 0; i < 3; i++) {
    queue();
    const pic = gl.present();
    if (pic) show(pic);
  }
};

/** Draws the warm-up into `ctx` (a canvas made like the stage's). Background: nothing waits for it. */
export const warmPipelines = async (ctx: Ctx, gl: GlBatch | null, side: [number, number], stage: [number, number], show: (b: ImageBitmap) => void): Promise<void> => {
  if (typeof createImageBitmap !== 'function' || typeof ImageData === 'undefined') return;
  try {
    const w = 24, h = 12;
    const px = new Uint8ClampedArray(w * h * 4).fill(1);
    const cpu = await createImageBitmap(new ImageData(px, w, h), { premultiplyAlpha: 'premultiply' });
    // A texture-backed source too (the rasteriser keys its programs on the source kind): a picture of a small accelerated canvas.
    const c = document.createElement('canvas');
    c.width = 256; c.height = 256;
    const cc = c.getContext('2d');
    cc?.drawImage(cpu, 0, 0);
    const gpu = await createImageBitmap(c, 0, 0, w, h);
    // The 2D kinds are warmed only on request (`__PAR_WARM2D`): this canvas is RGBA8 while the stage's are BGRA8 (program names in an
    // Edge trace, 2026-12-30), so on an RTX 4060 laptop they built 16 programs the stage never used, into the first seconds of
    // playback. The GPU batch's own composite goes through RGBA8 like this canvas, so its programs are the ones the stage uses.
    if ((globalThis as { __PAR_WARM2D?: boolean }).__PAR_WARM2D === true) {
      ctx.save();
      bitmapDraws(ctx, cpu, w, h);
      bitmapDraws(ctx, gpu, w, h);
      bitmapDraws(ctx, c, w, h);
      textDraws(ctx);
      ctx.restore();
    }
    if (gl && !gl.lost) glDraws(gl, cpu, ctx, side, stage, show);
    cpu.close(); gpu.close();
    c.width = 0; c.height = 0;
  } catch { /* part of this API missing: the frames build their programs as before */ }
};
