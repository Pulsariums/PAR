import type { ClipShape } from '../render/clipCss';
import type { Size } from '../layout/Layout';
import type { Overlay } from '../render/Overlay';

import type { Baked } from './bake';
import { filterPx, filterUserSpace } from './filterSpace';
import { GlBatch } from './gl/GlBatch';
import { Slots, type SlotProfile } from './layerSlots';
import { pickShed, type Candidate } from './shed';
import type { Sprite } from './raster';
import type { DrawItem } from './types';

export type CanvasMarkerOutcome = 'rendered' | 'shed' | 'skipped' | 'missing' | 'held' | 'unavailable';
export type CanvasMarker = (item: DrawItem, outcome: CanvasMarkerOutcome, start: number, end: number) => void;

/** Items of consecutive canvas events (in layer / file order): they share one canvas, DOM lines keep their place between runs. */
export interface Run {
  layer: number;
  index: number;
  items: DrawItem[];
}

/** Bitmaps of a frame, in the shape of its runs (null: nothing to draw for that item). */
export type Resolved = Array<Array<Sprite | Baked | null>>;

const DEG = Math.PI / 180;
const isBaked = (sp: Sprite | Baked): sp is Baked => 'x' in sp;
const MAX_PATHS = 1024;
/**
 * Page-thread time one frame may spend drawing items whose sprites are not built yet (text drawn directly, blur filters included).
 * A seek into a dense ending lacks a few hundred sprites at once and drew them all in one frame (220-690 ms); past this budget the
 * rest wait for their sprites, which the builders deliver within the next frames.
 */
const FALLBACK_MS = 6;
const NO_SHED = new Set<DrawItem>();

const sameNum = (a: number, b: number): boolean => a === b; // NaN never equals: an unset value forces a repaint, never a wrong skip
const samePoint = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/** Every field the composite reads from a draw item (the sprite itself is compared by object identity). */
const sameItem = (a: DrawItem, b: DrawItem): boolean =>
  a.id === b.id && a.index === b.index && a.layer === b.layer && a.key === b.key &&
  sameNum(a.alpha, b.alpha) && samePoint(a.anchor, b.anchor) && samePoint(a.org, b.org) &&
  sameNum(a.rot, b.rot) && sameNum(a.size, b.size) && sameNum(a.ax, b.ax) && sameNum(a.ay, b.ay) &&
  sameNum(a.shx, b.shx) && sameNum(a.shy, b.shy) && sameNum(a.blur ?? 0, b.blur ?? 0) &&
  sameNum(a.rx ?? 1, b.rx ?? 1) && a.still === b.still &&
  a.spec.size === b.spec.size && a.spec.scale === b.spec.scale &&
  a.clip.length === b.clip.length &&
  a.clip.every((c, i) => {
    const d = b.clip[i];
    return (c.rect === d.rect || (c.rect !== undefined && d.rect !== undefined && samePoint(c.rect, d.rect))) &&
      c.d === d.d && c.evenodd === d.evenodd &&
      (c.bbox === d.bbox || (c.bbox !== undefined && d.bbox !== undefined && samePoint(c.bbox, d.bbox)));
  });

interface LayerProfile extends SlotProfile {
  drawImages: number;
  drawOps: number;
  stateChanges: number;
}

/**
 * Draws a frame whose sprites are all resolved: one `drawImage` per item with its transform, opacity and clip, no DOM per event and no
 * building. The frame path only ever looks bitmaps up (see `CanvasPath`); pixels leave the stage only through here.
 */
export class CanvasLayer {
  private readonly slots: Slots;
  private readonly paths = new Map<string, Path2D>();
  private readonly fallbackMetrics = new Map<string, { baseline: number; boxW: number }>();
  /** The placement matrix `item` set last, and a scratch one for `clipAround`: reused, never allocated per item. */
  private readonly m = new Float64Array(6);
  private readonly m2 = new Float64Array(6);
  /** Bitmap-to-device matrix of a sprite handed to the GPU batch. */
  private readonly mb = new Float64Array(6);
  /** Consecutive sprites composed on the GPU (null: no hardware WebGL2, or it was lost; everything goes through the 2D context). */
  private gl: GlBatch | null = GlBatch.create();
  /** Items drawn and device pixels covered by the last `draw`. */
  drawn = 0;
  fillPx = 0;
  /** Items of the last `draw` left for their sprites once the fallback budget was spent (`FALLBACK_MS`). */
  waited = 0;
  /** Items of the last frame that were left out to meet the pixel budget (see `shed.ts`), and the ids of the ones left out last frame. */
  shed = 0;
  /** Last frame: time to draw the finished sprites (shedding only acts on this). */
  compositeMs = 0;
  /** Pixels the frame would fill with everything drawn (what the budget is compared with). */
  demandPx = 0;
  private shedIds = new Set<string>();
  private profile: LayerProfile | null = null;
  /** The last frame that was really composed: same inputs mean the stage already shows them, and clear+draw again would only repaint. */
  private prevFrame: { runs: Run[]; resolved: Resolved; budget: number } | null = null;
  /** Optional diagnostics hook; unset in normal playback. */
  onMarker: CanvasMarker | null = null;
  private readonly profileHooks: SlotProfile = {
    stateChange: () => { if (this.profile) this.profile.stateChanges++; },
    drawOp: () => { if (this.profile) this.profile.drawOps++; },
  };

  constructor(overlay: Overlay, readonly maxRuns = 6) {
    this.slots = new Slots(overlay, maxRuns);
    // A context that was lost and comes back shows a blank canvas: whatever the skip thinks the stage still shows is gone.
    this.slots.onRestored = () => { this.prevFrame = null; };
  }

  setProfiling(enabled: boolean): void {
    this.profile = enabled ? { drawImages: 0, drawOps: 0, stateChanges: 0, ...this.profileHooks } as LayerProfile : null;
    this.slots.setProfile(enabled ? this.profileHooks : null);
  }

  resetOperationCounts(): void {
    if (!this.profile) return;
    this.profile.drawImages = 0;
    this.profile.drawOps = 0;
    this.profile.stateChanges = 0;
  }

  operationCounts(): Pick<LayerProfile, 'drawImages' | 'drawOps' | 'stateChanges'> {
    return { drawImages: this.profile?.drawImages ?? 0, drawOps: this.profile?.drawOps ?? 0, stateChanges: this.profile?.stateChanges ?? 0 };
  }

  get stagePx(): number { return this.slots.stagePx; }

  /** A GPU batch composes this layer (draw-time blur is cheap there). */
  get gpu(): boolean { return this.gl !== null && !this.gl.lost; }

  /** Sprites the last frame drew through the GPU batch. */
  get gpuDrawn(): number { return this.gl?.drawn ?? 0; }

  resize(layout: Size, f: number): void {
    // A stage resize clears and re-fits every backing store: the pixels of the last composed frame are gone, so it is no longer a match.
    if (this.slots.needsResize(layout, f)) this.prevFrame = null;
    this.slots.resize(layout, f);
  }

  private path(d: string): Path2D {
    let p = this.paths.get(d);
    if (!p) {
      if (this.paths.size >= MAX_PATHS) this.paths.clear();
      this.paths.set(d, (p = new Path2D(d)));
    }
    return p;
  }

  /**
   * Draws the runs (canvas i = run i) and frees the canvases no run needs. `resolved` has the bitmap of every item (null = skip it).
   * `budget` caps the pixels filled in one frame: past it the least visible items are left out (Infinity = draw everything).
   */
  draw(runs: Run[], resolved: Resolved, budget = Infinity): void {
    // Nothing the stage shows has changed since the last real compose: same runs, same draw items (keys, transforms, alpha, clip),
    // same bitmaps, same budget. Repainting would clear the stage and draw the identical pixels again — the ending pays that every
    // display frame between two subtitle frames. Only trusted when no diagnostics hook is watching (markers must see every compose)
    // and when no slot lost its 2D context (a lost-and-restored canvas comes back blank: the pixels the skip believes are there are
    // gone, and only a repaint brings them back); the counters keep the last frame's values because the picture is the picture.
    if (this.prevFrame && !this.profile && !this.onMarker && !this.slots.lost() && this.sameFrame(this.prevFrame, runs, resolved, budget)) return;
    this.resetOperationCounts();
    this.drawn = 0;
    this.waited = 0;
    this.fillPx = 0;
    const t0 = performance.now();
    const left = this.leave(runs, resolved, budget);
    if (this.gl?.lost) this.gl = null;
    this.gl?.begin(this.slots.width, this.slots.height);
    let unavailable = false;
    const fallbackUntil = t0 + FALLBACK_MS;
    runs.forEach((run, i) => {
      const ctx = this.slots.open(i, run.layer, run.index);
      if (!ctx) {
        unavailable = true;
        if (this.onMarker) {
          const at = performance.now();
          for (const it of run.items) this.onMarker(it, 'unavailable', at, at);
        }
        return;
      }
      run.items.forEach((it, k) => {
        const sp = resolved[i][k];
        if (!sp) {
          const started = performance.now();
          if (started > fallbackUntil) {
            this.waited++;
            if (this.onMarker) this.onMarker(it, 'missing', started, started);
            return;
          }
          this.drawn++;
          this.gl?.flush(ctx);
          this.fallbackItem(ctx, it);
          if (this.onMarker) this.onMarker(it, 'rendered', started, performance.now());
          return;
        }
        if (left.has(it)) {
          if (this.onMarker) {
            const at = performance.now();
            this.onMarker(it, 'shed', at, at);
          }
          return;
        }
        this.drawn++;
        this.fillPx += sp.w * sp.h;
        const started = this.onMarker ? performance.now() : 0;
        if (this.gl && (isBaked(sp) || it.clip.length > 0 || it.shx !== 0 || it.shy !== 0)) this.gl.flush(ctx);
        if (isBaked(sp)) this.baked(ctx, it, sp);
        else this.item(ctx, it, sp);
        if (this.onMarker) this.onMarker(it, 'rendered', started, performance.now());
      });
      this.gl?.flush(ctx);
    });
    this.slots.closeFrom(runs.length);
    this.compositeMs = performance.now() - t0;
    // Remember what the stage shows now. A run whose canvas could not open left part of the frame undrawn — nothing may be
    // "skipped as already painted" against that. An empty frame is not a picture worth remembering either.
    this.prevFrame = !unavailable && runs.length ? { runs, resolved, budget } : null;
  }

  /** Same stage contents: identical runs, draw items and resolved bitmaps (object identity: a cached sprite is immutable) at the same budget. */
  private sameFrame(prev: { runs: Run[]; resolved: Resolved; budget: number }, runs: Run[], resolved: Resolved, budget: number): boolean {
    if (prev.budget !== budget || prev.runs.length !== runs.length) return false;
    for (let i = 0; i < runs.length; i++) {
      const a = prev.runs[i];
      const b = runs[i];
      if (a.layer !== b.layer || a.index !== b.index || a.items.length !== b.items.length) return false;
      for (let k = 0; k < b.items.length; k++) if (!sameItem(a.items[k], b.items[k]) || prev.resolved[i][k] !== resolved[i][k]) return false;
    }
    return true;
  }

  /** The items to leave out for `budget` (none when it fits). */
  private leave(runs: Run[], resolved: Resolved, budget: number): Set<DrawItem> {
    if (!(budget < Infinity)) {
      let demand = 0;
      for (let i = 0; i < runs.length; i++) {
        const items = runs[i].items;
        for (let k = 0; k < items.length; k++) {
          const sp = resolved[i][k];
          if (sp) demand += sp.w * sp.h;
        }
      }
      this.demandPx = demand;
      this.shedIds.clear();
      this.shed = 0;
      return NO_SHED;
    }
    const cand: Candidate[] = [];
    const items: DrawItem[] = [];
    runs.forEach((run, i) => run.items.forEach((it, k) => {
      const sp = resolved[i][k];
      if (!sp) return;
      cand.push({ area: sp.w * sp.h, alpha: it.alpha, wasShed: this.shedIds.has(it.id) });
      items.push(it);
    }));
    this.demandPx = cand.reduce((n, c) => n + c.area, 0);
    const out = new Set<DrawItem>();
    const ids = new Set<string>();
    pickShed(cand, budget).forEach((j) => { out.add(items[j]); ids.add(items[j].id); });
    this.shedIds = ids;
    this.shed = out.size;
    return out;
  }

  private baked(ctx: CanvasRenderingContext2D, it: DrawItem, sp: Baked): void {
    const f = this.slots.f;
    ctx.setTransform(f, 0, 0, f, 0, 0);
    this.stateChange();
    ctx.globalAlpha = Math.min(1, Math.max(0, it.alpha));
    this.stateChange();
    ctx.drawImage(sp.canvas as CanvasImageSource, 0, 0, sp.w, sp.h, sp.x, sp.y, sp.w / f, sp.h / f);
    this.drawImage();
  }

  private clip(ctx: CanvasRenderingContext2D, c: ClipShape): void {
    if (c.rect) {
      ctx.beginPath();
      ctx.rect(c.rect[0], c.rect[1], c.rect[2] - c.rect[0], c.rect[3] - c.rect[1]);
      ctx.clip();
      this.stateChange();
    } else {
      ctx.clip(this.path(c.d), c.evenodd ? 'evenodd' : 'nonzero');
      this.stateChange();
    }
  }

  private item(ctx: CanvasRenderingContext2D, it: DrawItem, sp: Sprite): void {
    const f = this.slots.f;
    const s = it.size / it.spec.size;
    const rxScale = (it.rx && it.spec.rx) ? it.rx / it.spec.rx : 1;
    // Transform and alpha are set for every item; only clipping needs a saved state.
    const clipped = it.clip.length > 0;
    if (clipped) {
      ctx.setTransform(f, 0, 0, f, 0, 0);
      ctx.save();
      this.stateChange();
      for (const c of it.clip) this.clip(ctx, c);
    }
    // The whole placement as one matrix, the product of the steps the DOM path applies (scale, rotation about `org`, box top-left,
    // shear, sprite offset): one setTransform per item instead of up to seven calls. With \frz 0 the rotation step is the identity.
    let a = f, b = 0, c = 0, d = f, e = 0, g = 0;
    if (it.rot !== 0) {
      const ox = it.org[0], oy = it.org[1];
      e += a * ox + c * oy; g += b * ox + d * oy;
      const r = it.rot * DEG, cos = Math.cos(r), sin = Math.sin(r);
      const a2 = a * cos + c * sin, b2 = b * cos + d * sin, c2 = c * cos - a * sin, d2 = d * cos - b * sin;
      a = a2; b = b2; c = c2; d = d2;
      e -= a * ox + c * oy; g -= b * ox + d * oy;
    }
    const bx = it.anchor[0] - it.ax * sp.boxW * s * rxScale, by = it.anchor[1] - it.ay * it.size;
    e += a * bx + c * by; g += b * bx + d * by;
    if (it.shx !== 0 || it.shy !== 0) {
      const a2 = a + c * it.shy, b2 = b + d * it.shy, c2 = a * it.shx + c, d2 = b * it.shx + d;
      a = a2; b = b2; c = c2; d = d2;
    }
    const sx = sp.ox * s * rxScale, sy = sp.oy * s;
    e += a * sx + c * sy; g += b * sx + d * sy;
    const m = this.m;
    m[0] = a; m[1] = b; m[2] = c; m[3] = d; m[4] = e; m[5] = g;
    if (this.gl && !clipped && it.shx === 0 && it.shy === 0) {
      // The bitmap lands scaled by kx, ky; a device-space sigma is that many texels less along each bitmap axis (rotation keeps the
      // axes, so the gaussian stays separable in texel space).
      const ky = s / it.spec.scale, kx = ky * rxScale, bp = it.blur ? it.blur * f * s : 0;
      const mb = this.mb;
      mb[0] = a * kx; mb[1] = b * kx; mb[2] = c * ky; mb[3] = d * ky; mb[4] = e; mb[5] = g;
      const sx = bp > 0 ? bp / (kx * Math.hypot(a, b)) : 0, sy = bp > 0 ? bp / (ky * Math.hypot(c, d)) : 0;
      if (this.gl.add(sp, mb, Math.min(1, Math.max(0, it.alpha)), sx, sy)) return;
      this.gl.flush(ctx);
    }
    ctx.setTransform(a, b, c, d, e, g);
    this.stateChange();
    ctx.globalAlpha = Math.min(1, Math.max(0, it.alpha));
    this.stateChange();
    const k = s / it.spec.scale;
    // Draw-time blur of an animated `\blur`: the plate is sharp and its `spec.pad` margin holds the tail, so the exact per-frame
    // sigma is a device-space filter around this single drawImage. The bitmap lands on the stage scaled by `f * s` device px per
    // bitmap px, and a baked sigma of `it.blur * spec.scale` device px would have scaled the same way: same pixels on screen.
    // Whether Chromium multiplies `ctx.filter` lengths by the CTM (user space, which would make `f` count twice) is settled by the
    // runtime probe in `filterSpace.ts`, not by spec readings; `filterPx` divides the radius back out only where that is the case.
    const blurPx = it.blur ? it.blur * f * s : 0;
    const dw = sp.w * k * rxScale, dh = sp.h * k;
    if (blurPx > 0) this.blurred(ctx, sp, dw, dh, `blur(${filterPx(blurPx, f, filterUserSpace())}px)`, blurPx);
    else ctx.drawImage(sp.canvas as CanvasImageSource, 0, 0, sp.w, sp.h, 0, 0, dw, dh);
    this.drawImage();
    if (clipped) {
      ctx.restore();
      this.stateChange();
    }
  }

  /**
   * A draw-time `ctx.filter` blur makes Chromium filter a layer as large as the clip: with no clip that is the whole stage, for every
   * such item (about 11 ms per small sprite on a 720p stage in software raster; an ending with a few hundred animated blurs stalled for
   * seconds per frame). A device-space rectangle around the item plus its blur tail bounds that layer, so the cost follows the item's
   * size. Same drawImage, same transform, same filter string: the pixels inside the rectangle are the ones the unclipped draw produced,
   * and nothing of the blur reaches beyond 3 sigma.
   */
  private blurred(ctx: CanvasRenderingContext2D, sp: Sprite, dw: number, dh: number, filter: string, sigmaDev: number): void {
    ctx.save();
    this.clipBox(ctx, this.m, dw, dh, Math.ceil(3 * sigmaDev) + 2);
    ctx.filter = filter;
    this.stateChange();
    ctx.drawImage(sp.canvas as CanvasImageSource, 0, 0, sp.w, sp.h, 0, 0, dw, dh);
    ctx.filter = 'none';
    ctx.restore();
    this.stateChange();
  }

  /** Clips to the device-space box of the user-space rectangle (0, 0, w, h) under the current transform, widened by `pad` device px. */
  private clipAround(ctx: CanvasRenderingContext2D, w: number, h: number, pad: number): void {
    if (typeof ctx.getTransform !== 'function') return;
    const t = ctx.getTransform();
    const m = this.m2;
    m[0] = t.a; m[1] = t.b; m[2] = t.c; m[3] = t.d; m[4] = t.e; m[5] = t.f;
    this.clipBox(ctx, m, w, h, pad);
  }

  /** `clipAround` for a matrix already known (the one `item` just set): no `getTransform` object per blurred item. */
  private clipBox(ctx: CanvasRenderingContext2D, m: Float64Array, w: number, h: number, pad: number): void {
    const a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5];
    const x1 = a * w + e, x2 = c * h + e, x3 = a * w + c * h + e;
    const y1 = b * w + f, y2 = d * h + f, y3 = b * w + d * h + f;
    const x0 = Math.floor(Math.min(e, x1, x2, x3)) - pad, y0 = Math.floor(Math.min(f, y1, y2, y3)) - pad;
    const xe = Math.ceil(Math.max(e, x1, x2, x3)) + pad, ye = Math.ceil(Math.max(f, y1, y2, y3)) + pad;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(x0, y0, xe - x0, ye - y0);
    ctx.clip();
    ctx.setTransform(a, b, c, d, e, f);
    this.stateChange();
  }

  private fallbackItem(ctx: CanvasRenderingContext2D, it: DrawItem): void {
    const f = this.slots.f;
    const spec = it.spec;
    ctx.save();
    this.stateChange();

    ctx.setTransform(f, 0, 0, f, 0, 0);
    this.stateChange();

    for (const c of it.clip) this.clip(ctx, c);

    if (it.rot !== 0) {
      ctx.translate(it.org[0], it.org[1]);
      this.stateChange();
      ctx.rotate(it.rot * DEG);
      this.stateChange();
      ctx.translate(-it.org[0], -it.org[1]);
      this.stateChange();
    }

    if (it.shx !== 0 || it.shy !== 0) {
      ctx.transform(1, it.shy, it.shx, 1, 0, 0);
      this.stateChange();
    }

    const fontPx = it.size * (spec.ratio ?? 1);
    ctx.font = `${spec.italic ? 'italic ' : ''}${spec.weight} ${fontPx}px ${spec.family}`;
    if ('fontKerning' in ctx) (ctx as any).fontKerning = spec.kerning ? 'auto' : 'none';
    if ('letterSpacing' in ctx) (ctx as any).letterSpacing = `${spec.spacing}px`;
    ctx.textBaseline = 'alphabetic';
    this.stateChange();

    const metricKey = `${spec.family}|${fontPx}|${spec.text}|${spec.spacing}`;
    let m = this.fallbackMetrics.get(metricKey);
    if (!m) {
      const tm = typeof ctx.measureText === 'function' ? ctx.measureText(spec.text) : null;
      const asc = tm?.fontBoundingBoxAscent ?? tm?.actualBoundingBoxAscent ?? fontPx * 0.8;
      const desc = tm?.fontBoundingBoxDescent ?? tm?.actualBoundingBoxDescent ?? fontPx * 0.2;
      const cell = asc + desc;
      const baseline = cell > 0 ? (it.size * asc) / cell : (it.size - cell) / 2 + asc;
      const boxW = (tm?.width ?? 0) * (spec.rx ?? 1);
      m = { baseline, boxW };
      if (this.fallbackMetrics.size < 512) this.fallbackMetrics.set(metricKey, m);
    }
    const { baseline, boxW } = m;

    ctx.translate(it.anchor[0] - it.ax * boxW, it.anchor[1] - it.ay * it.size);
    this.stateChange();

    const rx = (it.rx && spec.rx) ? it.rx : (spec.rx ?? 1);
    if (typeof ctx.scale === 'function' && rx !== 1) {
      ctx.scale(rx, 1);
      this.stateChange();
    }

    ctx.globalAlpha = Math.min(1, Math.max(0, it.alpha));
    this.stateChange();

    ctx.lineJoin = 'round';
    // A sprite that is not built yet is drawn as text: its blur (baked plate blur and the draw-time blur, both in layout units of the
    // sprite size) must come along, or a heavily blurred particle flashes as a sharp letter until its bitmap arrives.
    const k = it.size / spec.size;
    const drawBlur = it.blur ?? 0;
    for (const p of spec.plates) {
      const sigma = Math.hypot(p.blur, drawBlur) * k * f;
      if (sigma > 0) {
        ctx.save();
        const reach = 3 * sigma + (p.strokeW * k * f) / 2 + Math.hypot(p.dx + (p.shadow?.dx ?? 0), p.dy + (p.shadow?.dy ?? 0)) * k * f;
        this.clipAround(ctx, boxW, it.size, Math.ceil(reach) + 2 + Math.ceil(it.size * f));
        ctx.filter = `blur(${filterPx(sigma, f, filterUserSpace())}px)`;
      }
      if (p.shadow) {
        if (p.strokeW > 0) {
          ctx.lineWidth = p.strokeW;
          ctx.strokeStyle = p.shadow.colour;
          if (typeof ctx.strokeText === 'function') ctx.strokeText(spec.text, p.dx + p.shadow.dx, baseline + p.dy + p.shadow.dy);
          this.drawOp();
        }
        ctx.fillStyle = p.shadow.colour;
        if (typeof ctx.fillText === 'function') ctx.fillText(spec.text, p.dx + p.shadow.dx, baseline + p.dy + p.shadow.dy);
        this.drawOp();
      }
      if (p.stroke && p.strokeW > 0) {
        ctx.lineWidth = p.strokeW;
        ctx.strokeStyle = p.stroke;
        if (typeof ctx.strokeText === 'function') ctx.strokeText(spec.text, p.dx, baseline + p.dy);
        this.drawOp();
      }
      if (p.fill) {
        ctx.fillStyle = p.fill;
        if (typeof ctx.fillText === 'function') ctx.fillText(spec.text, p.dx, baseline + p.dy);
        this.drawOp();
      }
      if (sigma > 0) { ctx.filter = 'none'; ctx.restore(); }
    }

    ctx.restore();
    this.stateChange();
  }

  private stateChange(): void { if (this.profile) this.profile.stateChanges++; }

  private drawOp(): void {
    if (!this.profile) return;
    this.profile.drawOps++;
  }

  private drawImage(): void {
    if (!this.profile) return;
    this.profile.drawImages++;
    this.profile.drawOps++;
  }

  /** Drops canvases and paths (the stage is gone or the renderer is destroyed). */
  destroy(): void {
    this.slots.destroy();
    this.paths.clear();
    this.prevFrame = null;
  }
}
