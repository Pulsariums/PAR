import { lineMemo } from '../anim/lineMemo';
import type { PreparedLine } from '../anim/Prepared';
import type { LineEnv } from '../render/LineView';
import type { Overlay } from '../render/Overlay';

import { bakeable, bakeKey, type Baked } from './bake';
import { CanvasLayer, type CanvasMarkerOutcome, type Resolved, type Run } from './CanvasLayer';
import { estimateBuildMs } from './cost';
import { ShedController } from './shed';
import { analyzeLine, chooseMode, isDrawingLine, type Complexity } from './eligibility';
import type { Dropped } from './paint';
import { planLine } from './plan';
import { bakedBlur } from './blurVariant';
import { canvasSupported, type Sprite } from './raster';
import { SpriteCache } from './SpriteCache';
import { resetStates } from './states';
import { buildAhead } from './mainBuild';
import { frameSignature } from './key';
import type { CanvasProfile, DrawItem, PathStats, RenderMode, SpriteSpec } from './types';

/** What a frame does when a sprite it needs is not ready: `hold` presents nothing new (the previous frame stays, nothing is half drawn), `partial` draws what is ready. */
export type Policy = 'hold' | 'partial';

/** Same-frame fallback (playing, `partial`): wall ms the frame may spend building missing sprites on the page thread. */
const SYNC_BUILD_MS = 12;
/** Page-thread time a frame may spend baking blur classes it lacks (see `blurVariant`); past it the draw-time blur stays. */
const BAKE_MS = 4;
/** ... and how many sprites it may build while it is at it (the cost model gates each one; this bounds a pathological burst). */
const SYNC_MAX_BUILDS = 32;
/** A sprite the cost model puts above this (ms) is never built on the draw frame: the look-ahead and the hold path own the big ones. */
const SYNC_ITEM_MS = 4;

export interface Routed {
  line: PreparedLine;
  /** ms since line start. */
  rel: number;
  canvas: boolean;
}

/**
 * The canvas path of a scene: decides which lines it draws (sticky per line), plans and draws them, owns the sprite cache.
 * The frame path is a lookup and a draw: it never builds a sprite, never measures text and never waits. What is not ready is
 * reported (`onMissing`) to the look-ahead, which builds it first; the frame is then held or drawn without it (`Policy`).
 */
export type CanvasEventMarker = (item: DrawItem, outcome: CanvasMarkerOutcome, start: number, end: number) => void;

export class CanvasPath {
  private readonly layer: CanvasLayer;
  private marker: CanvasEventMarker | null = null;
  readonly cache: SpriteCache<Sprite>;
  private modes = new Map<string, 'dom' | 'canvas'>();
  /** Drawing lines already counted in offGpu (a WeakSet: no line memo is created for them). */
  private readonly drawingCounted = new WeakSet<PreparedLine>();
  private offGpu = 0;
  private readonly offGpuWhy: Record<string, number> = {};
  private readonly staticItems = new Map<string, { generation: number; item: DrawItem }>();
  private cacheGeneration = 0;
  private staticEnv = '';
  private scale = 0;
  private readonly dropped: Dropped = { blur: 0 };
  private skipped = 0;
  private merged = 0;
  private runs = 0;
  private busyUntil = -1;
  private readonly shedding = new ShedController();
  private profiling = false;
  private profile: CanvasProfile | null = null;
  /** Share of recent display frames that came late while playing (null = not playing: full quality). */
  load: number | null = null;
  /** Items of the last frame whose sprites were not ready, items missed in all frames, frames held back. */
  missing = 0;
  missedTotal = 0;
  held = 0;
  /** Set by the look-ahead: the items a frame needed and did not find. */
  onMissing: (items: DrawItem[]) => void = () => undefined;

  constructor(overlay: Overlay, readonly mode: () => RenderMode, capBytes: number, readonly loadShedding: () => 'auto' | 'off' = () => 'auto') {
    this.layer = new CanvasLayer(overlay);
    this.cache = new SpriteCache<Sprite>(capBytes);
    this.cache.landed = (sp) => this.layer.queueUpload(sp);
  }

  /** Uploads a few built bitmaps to the GPU batch's atlas ahead of their frame (called between frames). */
  preloadUploads(): void { this.layer.preloadUploads(); }

  /**
   * Sizes the stage before the first canvas line, so the GPU warm-up runs then: started by the first frame's resize it fell in the
   * first frames of the first line (39 to 44 ms frames in an Edge trace, 2026-12-30).
   */
  prepareStage(env: LineEnv): void { if (this.enabled && !this.layer.sized) this.layer.resize(env.layout, env.devScale ?? 1); }

  setProfiling(enabled: boolean): void {
    this.profiling = enabled;
    this.profile = null;
    this.layer.setProfiling(enabled);
  }

  setMarker(marker: CanvasEventMarker | null): void {
    this.marker = marker;
    this.layer.onMarker = marker;
  }

  get canvasProfile(): CanvasProfile | null { return this.profile; }

  clearProfile(): void { this.profile = null; }

  get enabled(): boolean { return this.mode() !== 'dom' && canvasSupported(); }

  complexity(line: PreparedLine): Complexity {
    const memo = lineMemo(line);
    const had = memo.complexity;
    if (had && had.owner === this) return had.value as Complexity;
    const c = analyzeLine(line);
    memo.complexity = { owner: this, value: c };
    return c;
  }

  /** True while canvas lines were on screen recently (upcoming qualifying lines are then warmed up). */
  busy(nowMs: number): boolean { return nowMs <= this.busyUntil; }

  /** Sum of the scores of the canvas-eligible visible lines (drawing lines are excluded without touching their memo). */
  private visibleLoad(visible: readonly PreparedLine[]): number {
    let load = 0;
    for (let i = 0; i < visible.length; i++) {
      const v = visible[i];
      if (isDrawingLine(v)) continue;
      const c = this.complexity(v);
      if (c.eligible) load += c.score;
    }
    return load;
  }

  /** Mode of every visible line (new lines are decided by the scene's load, then keep it for their whole life). */
  route(visible: readonly PreparedLine[], nowMs: number): boolean[] {
    if (!this.enabled) { this.modes.clear(); return visible.map(() => false); }
    const gpu = this.layer.gpu;
    const mode = this.mode();
    let next: Map<string, 'dom' | 'canvas'> | null = null;
    const out: boolean[] = new Array(visible.length);
    let load = -1;
    let any = false;
    let drawings = 0;
    for (let i = 0; i < visible.length; i++) {
      const l = visible[i];
      if (isDrawingLine(l)) {
        // Drawing lines are always DOM and deterministic per line: no mode-map entry, no eligibility/state/load work.
        out[i] = false;
        if (gpu && !this.drawingCounted.has(l)) { this.drawingCounted.add(l); drawings++; }
        continue;
      }
      const id = l.event.id;
      let m = this.modes.get(id);
      if (!m) {
        const c = this.complexity(l);
        if (load < 0) load = this.visibleLoad(visible);
        // With WebGL2 every line the canvas can draw goes there: the DOM's SVG filters and text build browser GPU programs the
        // first time each kind shows, mid-playback, and nothing outside the batch can build them ahead (Edge traces, 2026-12-30).
        m = c.eligible && mode !== 'dom' && gpu ? 'canvas' : chooseMode(mode, c, load, this.busy(nowMs));
        if (m === 'dom' && gpu) { this.offGpu++; const r = c.reason || 'mode'; this.offGpuWhy[r] = (this.offGpuWhy[r] ?? 0) + 1; }
      }
      if (!next) next = new Map();
      next.set(id, m);
      out[i] = m === 'canvas';
      if (out[i]) any = true;
    }
    if (gpu && drawings > 0) { this.offGpu += drawings; this.offGpuWhy.drawing = (this.offGpuWhy.drawing ?? 0) + drawings; }
    if (next) this.modes = next; else this.modes.clear();
    if (any) this.busyUntil = nowMs + 2000;
    return out;
  }

  /** Draws the canvas lines of this frame; `seq` is the whole visible sequence, so DOM lines split the canvas lines into runs. True when the frame is complete (every sprite was ready and it was drawn). */
  render(seq: readonly Routed[], env: LineEnv, policy: Policy = 'partial'): boolean {
    const started = this.profiling ? performance.now() : 0;
    const hitsBefore = this.cache.hits;
    const missesBefore = this.cache.misses;
    this.profile = null;
    this.layer.resetOperationCounts();
    const f = env.devScale ?? 1;
    const staticEnv = `${f}|${env.borderScale}|${env.blurScale ?? 1}|${env.layout.width}x${env.layout.height}`;
    // Sprites carry their scale in the key; the first render must keep what the look-ahead built before any canvas line was on screen.
    if ((this.scale !== 0 && f !== this.scale) || (this.staticEnv !== '' && staticEnv !== this.staticEnv)) { this.cache.clear(); this.cacheGeneration++; this.staticItems.clear(); resetStates(); }
    this.staticEnv = staticEnv;
    this.scale = f;
    this.cache.sweep();
    this.layer.resize(env.layout, f);
    const runs: Run[] = [];
    let open: Run | null = null;
    for (const r of seq) {
      if (!r.canvas) { open = null; continue; }
      const animated = this.complexity(r.line).animated;
      const isStatic = !r.line.animated && animated.size === 0;
      const cacheKey = isStatic ? `${r.line.event.id}:${this.cacheGeneration}:${env.devScale ?? 1}` : '';
      let it: DrawItem;
      if (cacheKey) {
        const hit = this.staticItems.get(cacheKey);
        it = hit?.generation === this.cacheGeneration ? hit.item : planLine(r.line, r.rel, env, animated, this.dropped);
        this.staticItems.set(cacheKey, { generation: this.cacheGeneration, item: it });
        if (this.staticItems.size > 4096) this.staticItems.delete(this.staticItems.keys().next().value!);
      } else it = planLine(r.line, r.rel, env, animated, this.dropped);
      // Fully transparent (`\alpha&HFF&`, a fade at its end): drawing it changes no pixel, so it needs no sprite, no slot and no draw.
      if (!(it.alpha > 0)) continue;
      if (!open) {
        if (runs.length >= this.layer.maxRuns) { open = runs[runs.length - 1]; this.merged++; } else runs.push((open = { layer: it.layer, index: it.index, items: [] }));
      }
      open.items.push(it);
    }
    this.runs = runs.length;
    const { resolved, missing } = this.resolve(runs, this.load !== null);
    this.missing = missing.length;
    this.missedTotal += missing.length;
    if (missing.length) this.onMissing(missing);
    if (missing.length && policy === 'hold') {
      this.held++;
      this.markItems(missing, 'held');
      this.finishProfile(runs, resolved, started, hitsBefore, missesBefore);
      return false;
    }
    if (missing.length) this.markItems(missing, 'missing');
    const shedMode = this.loadShedding ? this.loadShedding() : 'auto';
    this.shedding.enabled = shedMode !== 'off';
    if (this.load === null || !this.shedding.enabled) this.shedding.reset();
    else this.shedding.update(this.load, this.layer.demandPx, this.layer.stagePx, this.layer.compositeMs);
    this.layer.draw(runs, resolved, this.shedding.budget);
    this.finishProfile(runs, resolved, started, hitsBefore, missesBefore);
    return missing.length === 0;
  }

  private finishProfile(runs: Run[], resolved: Resolved, started: number, hitsBefore: number, missesBefore: number): void {
    if (!this.profiling) return;
    const ops = this.layer.operationCounts();
    this.profile = {
      drawImages: ops.drawImages,
      drawOps: ops.drawOps,
      stateChanges: ops.stateChanges,
      spriteLookups: this.cache.hits - hitsBefore + this.cache.misses - missesBefore,
      spriteHits: this.cache.hits - hitsBefore,
      spriteMisses: this.cache.misses - missesBefore,
      jsMs: performance.now() - started,
      signature: frameSignature(runs, resolved),
    };
  }

  /** The bitmaps of a frame: looked up, never built. The clip-cut version of a sprite is used when the look-ahead made it (the same pixels as clipping on the draw). */
  private resolve(runs: Run[], syncBuild = false): { resolved: Resolved; missing: DrawItem[] } {
    // Same-frame fallback while playing: a sprite this frame lacks and the builders have not delivered is built on the page thread now,
    // under a deadline and a count so a burst cannot crush the frame. `buildAhead` is the exact same construction the look-ahead does
    // (same spec, same key, same pixels, mask/tint reuse included), so quality, timing and cache semantics are unchanged.
    const deadline = syncBuild ? performance.now() + SYNC_BUILD_MS : 0;
    let built = 0;
    const missing: DrawItem[] = [];
    // Without a GPU batch, draw-time blurs are baked once per sigma class (see `blurVariant`), a few milliseconds of baking per frame.
    const baked = (globalThis as { __PAR_BAKEBLUR?: boolean }).__PAR_BAKEBLUR !== false && !this.layer?.gpu;
    const bakeUntil = performance.now() + BAKE_MS;
    const canBake = (): boolean => performance.now() < bakeUntil;
    const resolved = runs.map((run) => run.items.map((it, k): Sprite | Baked | null => {
      if (it.alpha < 0.004) {
        this.mark(it, 'skipped');
        return null;
      }
      let sp = this.cache.lookup(it.key);
      if (sp === undefined && syncBuild && this.syncWorth(it, deadline - performance.now(), built)) {
        this.prebuild(it.key, it.spec);
        sp = this.cache.peek(it.key);
        built++;
      }
      if (sp === undefined) { missing.push(it); return null; }
      if (!sp) {
        this.skipped++;
        this.mark(it, 'skipped');
        return null;
      }
      if (baked && it.blur) {
        const v = bakedBlur(it, sp, this.cache as never, canBake);
        if (v) { run.items[k] = v.item; return v.sprite; }
      }
      const c = bakeable(it);
      return (c && (this.cache.peek(bakeKey(it, c)) as Baked | null | undefined)) || sp;
    }));
    return { resolved, missing };
  }

  /** A synchronous build starts only when the cost model says it fits the time left; the first build of a frame is allowed to overshoot so the frame is never left empty. Bounded by `SYNC_MAX_BUILDS`. */
  private syncWorth(it: DrawItem, leftMs: number, built: number): boolean {
    if (built >= SYNC_MAX_BUILDS) return false;
    const cost = estimateBuildMs(it.spec);
    if (cost > SYNC_ITEM_MS) return false;
    return cost <= leftMs || (built === 0 && leftMs > 0);
  }

  private mark(item: DrawItem, outcome: CanvasMarkerOutcome): void {
    if (!this.marker) return;
    const at = performance.now();
    this.marker(item, outcome, at, at);
  }

  private markItems(items: readonly DrawItem[], outcome: CanvasMarkerOutcome): void {
    if (!this.marker) return;
    const at = performance.now();
    for (const item of items) this.marker(item, outcome, at, at);
  }

  /** Look-ahead build (page thread): not counted as a draw-time miss. */
  prebuild(key: string, spec: SpriteSpec): void { buildAhead(this.cache, key, spec); }

  stats(): PathStats {
    return {
      sprites: this.cache.size, spriteBytes: this.cache.bytes, spriteHits: this.cache.hits, spriteMisses: this.cache.misses, prewarmed: this.cache.prewarmed,
      evictions: this.cache.evictions, detailDropped: this.dropped.blur, skipped: this.skipped, runs: this.runs, runsMerged: this.merged, drawn: this.layer.drawn, shed: this.layer.shed, shedBudgetMpx: this.shedding.budget < Infinity ? Math.round(this.shedding.budget / 1e4) / 100 : 0, fillMpx: Math.round(this.layer.fillPx / 1e4) / 100,
      missing: this.missing, missedTotal: this.missedTotal, held: this.held, compositeMs: Math.round(this.layer.compositeMs * 100) / 100,
      gpuDrawn: this.layer.gpuDrawn, offGpu: this.offGpu, offGpuWhy: { ...this.offGpuWhy },
    };
  }

  /** Fonts changed or the stage was rebuilt: bitmaps and sticky decisions are stale. */
  clear(preserveSprites = false): void {
    this.profile = null;
    if (!preserveSprites) {
      this.cache.clear();
      this.cache.sweep();
    }
    this.modes.clear();
    this.cacheGeneration++;
    this.staticEnv = '';
    this.staticItems.clear();
    resetStates();
    this.layer.draw([], []);
  }

  destroy(): void {
    this.clear();
    this.layer.destroy();
  }
}
