import { makeSurface, surfaceContext, type Sprite } from './raster';
import type { DrawItem } from './types';

/**
 * Baked blur for draw-time-blurred items when no GPU batch composes the layer. A `ctx.filter` blur at composition costs Chromium a
 * filter layer per item: an ending with ~275 small animated blurs per frame spent half of every frame there in software raster (24 ->
 * 49 fps without it). The draw-time blur is one gaussian over the sharp sprite, so the same gaussian applied once to the sprite bitmap
 * at its own resolution gives the same pixels; with the per-frame sigma quantized on a log scale (relative steps of `STEP`), a blur
 * animation reuses each baked bitmap for many frames and most frames draw plain bitmaps. A class not baked yet is baked on the spot
 * while the frame's small budget lasts, else a baked neighbour within `NEAR` steps stands in, else the exact draw-time blur is kept.
 */
const STEP = 0.04;
/** Layout units: below this the log scale turns linear (sigma near 0 needs absolute steps, not relative ones). */
const EPS = 0.08;
const NEAR = 2;

export const blurClass = (sigma: number): number => Math.round(Math.log1p(sigma / EPS) / STEP);
export const classSigma = (n: number): number => Math.expm1(n * STEP) * EPS;

interface Store {
  peek(key: string): Sprite | null | undefined;
  getOrBuild(key: string, build: () => Sprite | null): Sprite | null;
}

/** Last class asked for, per line id. */
const seen = new Map<string, number>();
/** Baked classes (`class * 4096 + stretch class + 2048`) per sprite key. */
const baked = new Map<string, Set<number>>();

const isSprite = (s: unknown): s is Sprite => !!s && typeof s === 'object' && 'canvas' in s && 'boxW' in s;

/** Horizontal rescale classes (`\\fscx` animating against the sprite's own): relative steps of 1%. */
const RX_STEP = 0.01;

/** The sprite stretched horizontally by `rq` and blurred by `sigmaPx` (bitmap px) in that stretched space, as the draw would see it. */
const bake = (sp: Sprite, sigmaPx: number, rq: number): Sprite | null => {
  const w = Math.max(1, Math.ceil(sp.w * rq));
  const c = makeSurface(w, sp.h);
  const ctx = surfaceContext(c);
  if (!ctx) return null;
  ctx.filter = `blur(${sigmaPx}px)`;
  ctx.drawImage(sp.canvas as CanvasImageSource, 0, 0, sp.w, sp.h, 0, 0, sp.w * rq, sp.h);
  // Chromium records canvas commands and rasterises them when the bitmap is first used, which would put the blur back into the
  // frame's commit (and outside the bake budget). Taking the ImageBitmap rasterises it here, inside the budget.
  const bitmap = 'transferToImageBitmap' in c ? c.transferToImageBitmap() : c;
  return { ...sp, canvas: bitmap, w, boxW: sp.boxW * rq, ox: sp.ox * rq, bytes: w * sp.h * 4 };
};

/**
 * The bitmap and item to draw for `it` with its blur baked in, or null to keep the draw-time blur. `canBake` says whether this
 * frame may still bake a missing class now. A shear qualifies not: the draw's device-space filter would
 * then differ from a blur baked in bitmap space.
 */
export const bakedBlur = (it: DrawItem, sp: unknown, store: Store, canBake: () => boolean): { item: DrawItem; sprite: Sprite } | null => {
  if (!it.blur || it.clip.length || it.shx !== 0 || it.shy !== 0 || !isSprite(sp)) return null;
  // The draw stretches the bitmap by `r` horizontally; the bake does it at the nearest 1% class and the draw keeps the residual.
  const r = it.rx && it.spec.rx ? it.rx / it.spec.rx : 1;
  const rc = Math.round(Math.log(r) / RX_STEP), rq = Math.exp(rc * RX_STEP);
  const n = blurClass(it.blur);
  const keyOf = (c: number): string => `V${c}|${rc}|${it.key}`;
  // The classes baked for this sprite and stretch: the neighbour search asks this set, not the sprite cache with four more long keys.
  let have = baked.get(it.key);
  const id = (c: number): number => c * 4096 + rc + 2048;
  const peek = (c: number): Sprite | null | undefined => {
    if (!have?.has(id(c))) return undefined;
    const w = store.peek(keyOf(c));
    if (w === undefined) have.delete(id(c));
    return w;
  };
  let k = keyOf(n);
  let v = peek(n);
  // Bake a class only once a line has asked for it two frames in a row: a class that changes every frame (a fast \\fscx or
  // \\blur sweep) would cost a bake per frame, more than the draw-time blur it replaces.
  const again = seen.get(it.id) === n * 4096 + rc;
  seen.set(it.id, n * 4096 + rc);
  if (seen.size > 16384) seen.clear();
  if (v === undefined && again && canBake()) {
    v = store.getOrBuild(k, () => bake(sp, classSigma(n) * it.spec.scale, rq));
    if (baked.size > 65536) baked.clear();
    if (!have) baked.set(it.key, (have = new Set()));
    have.add(id(n));
  }
  for (let d = 1; !v && have && d <= NEAR; d++) {
    for (let c = n - d; c <= n + d && !v; c += 2 * d) {
      if (c < 0) continue;
      const w = peek(c);
      if (w) { v = w; k = keyOf(c); }
    }
  }
  return v ? { item: { ...it, blur: undefined, key: k, rx: it.spec.rx * (r / rq) }, sprite: v } : null;
};
