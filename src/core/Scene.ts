import { evalStates, firstStateInto, prepareLine, type PreparedLine } from '../anim/Prepared';
import { collisionShift, type Placed } from '../layout/Collision';
import { inflate, stackDirection } from '../layout/Stacking';
import { CanvasPath, type Policy } from '../canvas/CanvasPath';
import type { SpriteWorkers } from '../canvas/workers/size';
import type { CanvasStats, RenderMode } from '../canvas/types';
import type { FaceInfo } from '../canvas/workers/pool';
import { LineView, LineViewPool, lineViewShape, type LineEnv } from '../render/LineView';
import type { Overlay } from '../render/Overlay';
import { StripCanvas } from '../render/stripCanvas';
import type { AssEvent, ParsedScript } from '../types/script';

import { Lookahead } from './Lookahead';
import { LAZY_PREPARE_LINES, Timeline } from './Timeline';
import { RenderLogger, type SceneDiagnosticsSample } from './Diagnostics';
import type { CanvasMarkerOutcome } from '../canvas/CanvasLayer';

export const MAX_DOM_BUDGET = 256;
/** Synchronous `prepareLine` budget per window update; the rest of the window is prepared between frames. */
const WINDOW_SYNC_PREPARE = 24;
const prepState = {} as never;

import { coalesceStripLines } from './coalesce';

export { coalesceStripLines, isStripClip, isVectorDrawing, hasActualText } from './coalesce';

/**
 * Keeps the DOM in sync with the visible events: builds a LineView when an event appears,
 * updates only animated lines per frame, and releases the DOM when it disappears.
 */
export class Scene {
  private timeline = new Timeline([]);
  private readonly views = new Map<string, LineView>();
  private readonly viewPool = new LineViewPool();
  private readonly placed = new Map<string, Placed>();
  /** Event indexes that must not be drawn (lines waiting for a missing font). */
  hold: ReadonlySet<number> | null = null;
  /** Windowed script: lines are only drawn while this says the time is loaded. */
  covers: ((tMs: number) => boolean) | null = null;

  private readonly canvas: CanvasPath;
  private readonly stripCanvas: StripCanvas;
  private stripLines = 0;
  private parseFocus = 0;
  private parseGen = 0;
  private parseActive = false;
  private parsePending = false;
  private parseChannel: MessageChannel | null = null;
  private lastRenderAt = 0;
  private readonly ahead: Lookahead;
  private canvasOn = false;
  private renderEpoch = 0;
  private pendingReadyEpoch = -1;
  private pendingReadyGeneration = -1;
  private diagnosticsEnabled = false;
  private diagnosticSample: SceneDiagnosticsSample | null = null;
  private logger: RenderLogger | null = null;
  private markerMediaTime = 0;
  private markerGeneration = -1;
  private markerEpoch = -1;

  constructor(
    private readonly overlay: Overlay,
    mode: () => RenderMode = () => 'auto',
    cacheBytes = 96 << 20,
    workers: () => SpriteWorkers = () => 'auto',
    loadShedding: () => 'auto' | 'off' = () => 'auto',
    private maxDomBudget = MAX_DOM_BUDGET,
  ) {
    this.canvas = new CanvasPath(overlay, mode, cacheBytes, loadShedding);
    this.stripCanvas = new StripCanvas(overlay);
    this.ahead = new Lookahead(this.canvas, () => ({
      startingIn: (a, b) => this.timeline.startingIn(a, b), startCount: (a, b) => this.timeline.startCount(a, b), prepareAhead: (a, b, u) => this.timeline.prepareAhead(a, b, u), visibleAt: (t) => this.timeline.visibleAt(t), startMs: this.startOf, covers: this.covers,
    }), workers);
  }

  setDomBudget(budget: number): void { this.maxDomBudget = Math.max(1, budget); }
  get domBudget(): number { return this.maxDomBudget; }

  /** Fonts the page has loaded (bytes), for the sprite workers. */
  setFaces(faces: FaceInfo[]): void { this.ahead.setFaces(faces); }

  /** Counters of the canvas path and how many visible lines each path draws. */
  get renderStats(): { canvas: CanvasStats; domLines: number; canvasLines: number; stripLines: number } {
    return { canvas: { ...this.canvas.stats(), ...this.ahead.stats() }, domLines: this.views.size, canvasLines: this.canvasLines, stripLines: this.stripLines };
  }

  private canvasLines = 0;

  /** Share of recent display frames that were late while playing, null when not playing (see `LoadMeter`). */
  setLoad(late: number | null): void { this.canvas.load = late; }

  /** A frame that lacked sprites has them now (see `Lookahead.onReady`): the owner draws it again. */
  set onReady(fn: (epoch: number, generation: number) => void) { this.ahead.onReady = () => fn(this.pendingReadyEpoch, this.pendingReadyGeneration); }

  /** The held render epoch whose sprites are still being built, or -1 when no frame is waiting. */
  get readyEpoch(): number { return this.pendingReadyEpoch; }

  /** Renderer request generation associated with the held frame, or -1 when no frame is waiting. */
  get readyGeneration(): number { return this.pendingReadyGeneration; }

  /** Ms the playhead would have to wait for every planned sprite to be built before its frame; 0 = playing on is safe. */
  deficit(t: number): number { return this.ahead.deficit(t); }

  /** Subtitle ms until which every planned sprite is built and available. */
  readyUntil(): number { return this.ahead.readyUntil(); }

  /** Sprite workers are running (page-thread building alone is too slow to buy time by holding the picture). */
  get buffers(): boolean { return this.ahead.hasWorkers; }

  /** Explicit seeks cancel warming even for jumps smaller than the playback discontinuity threshold. */
  cancelWarm(): void { this.ahead.clear(); }

  /** How far ahead live preparation plans (subtitle milliseconds). */
  setWarmRange(ms: number): void { this.ahead.setRange(ms); }

  /** Scenes with more pending lines than this are force-prepared (temperature). */
  setTemperature(n: number): void { this.ahead.setTemperature(n); }

  /** Everything currently planned that is not built yet. */
  warmPending(): number { return this.ahead.stats().pending + this.ahead.stats().planQueued; }

  /** Whether the frame at `tMs` can be drawn from already built sprites and source events. */
  readyAt(tMs: number): boolean {
    return (!this.covers || this.covers(tMs)) && (this.ahead.deficit(tMs) === 0 || this.ahead.readyUntil() >= tMs);
  }

  /** Work is planned and nothing is working on it: a frame waiting for it would wait forever. */
  get stuck(): boolean { return this.ahead.stuck; }

  setDiagnostics(enabled: boolean): void {
    this.diagnosticsEnabled = enabled;
    this.canvas.setProfiling(enabled);
    if (!enabled) this.diagnosticSample = null;
  }

  get diagnostics(): SceneDiagnosticsSample | null { return this.diagnosticSample; }

  setLogger(logger: RenderLogger | null): void {
    this.logger = logger;
    this.canvas.setMarker(logger ? (item, outcome, start, end) => this.markCanvas(item, outcome, start, end) : null);
  }

  private markCanvas(item: { id: string; index: number }, outcome: CanvasMarkerOutcome, start: number, end: number): void {
    this.logger?.mark({ id: item.id, index: item.index, mediaTime: this.markerMediaTime, generation: this.markerGeneration, epoch: this.markerEpoch, path: 'canvas', start, end, outcome });
  }

  private markDom(line: PreparedLine, start: number, end: number): void {
    this.logger?.mark({ id: line.event.id, index: line.event.index, mediaTime: this.markerMediaTime, generation: this.markerGeneration, epoch: this.markerEpoch, path: 'dom', start, end, outcome: 'rendered' });
  }

  setScript(script: ParsedScript | null, preserveSprites = false, reuse = false, swaps: ReadonlyMap<AssEvent, AssEvent> | null = null): void {
    // An edit of a few lines (see `ScriptHost.patch`): events that did not change keep their prepared line.
    const kept = new Map<AssEvent, PreparedLine>();
    if (reuse && !swaps) for (const l of this.timeline.preparedLines()) kept.set(l.event, l);
    this.clear(preserveSprites);
    this.covers = null;
    const prep = (e: AssEvent): PreparedLine => kept.get(e) ?? prepareLine(e, script!.styles, script!.info);
    this.timeline = !script ? new Timeline([])
      : swaps ? this.timeline.swapped(swaps, prep)
      : script.events.length > LAZY_PREPARE_LINES ? Timeline.lazy(script.events, prep)
      : new Timeline(script.events.map(prep));
  }

  /**
   * Windowed script: applies a window change incrementally. Added lines near the playhead are prepared now; the rest stay
   * lazy in `Timeline` (prepared on first query). Returns the lines prepared synchronously (what the font layer scans).
   */
  setWindow(
    _events: Iterable<AssEvent>, added: Iterable<AssEvent>, removed: readonly number[],
    script: Pick<ParsedScript, 'styles' | 'info'>, focusMs = 0,
  ): PreparedLine[] {
    this.diagnosticSample = null;
    this.pendingReadyEpoch = -1;
    this.pendingReadyGeneration = -1;
    const prep = (e: AssEvent): PreparedLine => {
      const line = prepareLine(e, script.styles, script.info);
      // Warm the prefix state while the line is being prepared in the background; the strip canvas then only folds the
      // per-frame part instead of building every line's memo in the first frame that shows it.
      if (line.event.fragments.length === 1) firstStateInto(line, 0, script.styles, prepState);
      return line;
    };
    const fresh = this.timeline.merge(added, removed, prep, { focusMs, syncLimit: WINDOW_SYNC_PREPARE });
    this.cancelPrepare();
    if (fresh.length >= WINDOW_SYNC_PREPARE) this.startPrepare(focusMs);
    return fresh;
  }

  /** Prepares the rest of a newly added window in short slices between frames instead of one long update task. */
  private startPrepare(focusMs: number): void {
    this.parseFocus = focusMs;
    this.parseActive = true;
    this.parseGen++;
    this.armPrepare();
  }

  private armPrepare(): void {
    if (!this.parseActive || this.parsePending) return;
    this.parsePending = true;
    if (!this.parseChannel && typeof MessageChannel !== 'undefined') {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => this.runPrepare();
      this.parseChannel = ch;
    }
    if (this.parseChannel) this.parseChannel.port2.postMessage(0);
    else setTimeout(() => this.runPrepare(), 0);
  }

  private runPrepare(): void {
    this.parsePending = false;
    if (!this.parseActive) return;
    const gen = this.parseGen;
    const lo = this.parseFocus - 500, hi = this.parseFocus + 6000;
    const now = performance.now();
    // During playback (frames every few tens of ms) keep slices tiny so they never push the next frame late; while the
    // scene is idle (loading, paused) prepare faster.
    const slice = now - this.lastRenderAt < 80 ? 1.5 : 4;
    const done = this.timeline.prepareRange(lo, hi, now + slice);
    if (gen === this.parseGen && this.parseActive && (!done || this.timeline.hasUnprepared(lo, hi))) this.armPrepare();
  }

  private cancelPrepare(): void {
    this.parseActive = false;
    this.parseGen++;
  }

  /** Every prepared line of the loaded script (what the font layer scans). */
  get prepared(): readonly PreparedLine[] {
    return this.timeline.all;
  }

  get activeCount(): number {
    return this.views.size + this.canvasLines + this.stripLines;
  }

  /** Renders at integer ms `t`. `force` re-applies static lines too (after layout/option changes). */
  render(t: number, env: LineEnv, force: boolean, policy: Policy = 'partial', generation = -1, mediaTime = t / 1000): boolean {
    const epoch = ++this.renderEpoch;
    this.pendingReadyEpoch = policy === 'hold' ? epoch : -1;
    this.pendingReadyGeneration = policy === 'hold' ? generation : -1;
    this.markerMediaTime = mediaTime;
    this.markerGeneration = generation;
    this.markerEpoch = epoch;
    const sceneStart = this.diagnosticsEnabled ? performance.now() : 0;
    this.lastRenderAt = sceneStart || performance.now();
    this.ahead.begin(t, env);
    let complete = true;
    const all = this.covers && !this.covers(t) ? [] : this.timeline.visibleAt(t);
    const visible = this.hold ? all.filter((l) => !this.hold!.has(l.event.index)) : all;
    let route: boolean[] | null = null;
    let stripMask: Uint8Array | null = null;
    let domLinesToRender: PreparedLine[];
    // A worker-coalesced strip frame arrives small and already carries quads: try the strip canvas before the per-line
    // canvas routing and main-thread coalescing pass, and skip both when it draws the frame.
    if (visible.length > 0 && visible.length <= 600) stripMask = this.stripCanvas.draw(visible, t, env);
    if (stripMask) {
      domLinesToRender = visible;
    } else {
      if (visible.length > 0) this.stripCanvas.hide();
      route = this.canvas.route(visible, t);
      const domCandidates = visible.filter((_, i) => !route![i]);
      domLinesToRender = coalesceStripLines(domCandidates, env.styles);
      let anyCanvasRoute = false;
      for (let i = 0; i < route.length; i++) if (route[i]) { anyCanvasRoute = true; break; }
      if (!anyCanvasRoute && domLinesToRender.length > 0) stripMask = this.stripCanvas.draw(domLinesToRender, t, env);
      if (!stripMask) this.stripCanvas.hide();
    }
    let stripCount = 0;
    let domLines: PreparedLine[] = domLinesToRender;
    if (stripMask) {
      domLines = [];
      for (let i = 0; i < domLinesToRender.length; i++) {
        if (stripMask[i]) stripCount++;
        else domLines.push(domLinesToRender[i]);
      }
    }
    this.stripLines = stripCount;
    const ids = new Set(domLines.map((l) => l.event.id));
    const retiredByShape = new Map<string, LineView[]>();
    for (const [id, view] of this.views) {
      if (ids.has(id)) continue;
      const bucket = retiredByShape.get(view.shape);
      if (bucket) bucket.push(view); else retiredByShape.set(view.shape, [view]);
      this.views.delete(id);
      this.placed.delete(id);
    }
    // Retired views were pushed in paint order; reverse each bucket so pop() hands them out in that same order. New lines
    // then keep their roots in place instead of reversing the DOM (which forced a full layout every coalesced frame).
    for (const bucket of retiredByShape.values()) bucket.reverse();
    const domStart = this.diagnosticsEnabled ? performance.now() : 0;
    const paintOrder: Array<{ el: HTMLElement; layer: number; index: number }> = new Array(domLines.length);
    for (let i = 0; i < domLines.length; i++) {
      const line = domLines[i];
      const root = this.renderDom(line, t, env, force, retiredByShape);
      paintOrder[i] = { el: root, layer: line.event.layer, index: line.event.index };
    }
    for (const bucket of retiredByShape.values()) {
      for (let i = 0; i < bucket.length; i++) this.viewPool.release(bucket[i]);
    }
    this.overlay.syncOrder(paintOrder);
    let domMs: number | null = null;
    if (this.diagnosticsEnabled && domLines.length > 0) domMs = performance.now() - domStart;
    this.canvasLines = stripMask || !route ? 0 : route.filter(Boolean).length;
    let canvasMs: number | null = null;
    if (this.canvasLines > 0 || this.canvasOn) {
      const t0 = performance.now();
      complete = this.canvas.render(visible.map((line, i) => ({ line, rel: t - this.timeline.startMs(line), canvas: route ? route[i] === true : false })), env, policy);
      const canvasElapsed = performance.now() - t0;
      this.canvasOn = this.canvasLines > 0;
      this.ahead.note(t, env, canvasElapsed);
      if (this.diagnosticsEnabled && this.canvasLines > 0) canvasMs = canvasElapsed;
    } else {
      this.canvas.clearProfile();
      this.ahead.note(t, env, null); // No canvas line on screen: the next burst still needs its sprites, so look ahead now and then.
    }
    if (this.diagnosticsEnabled) {
      this.diagnosticSample = {
        sceneMs: performance.now() - sceneStart,
        domMs,
        canvasMs,
        visible,
        route: route ?? [],
        canvas: this.canvasLines > 0 ? this.canvas.canvasProfile : null,
      };
    }
    if (complete) {
      this.pendingReadyEpoch = -1;
      this.pendingReadyGeneration = -1;
    }
    return complete;
  }

  private readonly startOf = (l: PreparedLine): number => this.timeline.startMs(l);

  private renderDom(line: PreparedLine, t: number, env: LineEnv, force: boolean, retiredByShape?: Map<string, LineView[]>): HTMLElement {
    const rel = t - this.timeline.startMs(line);
    const existing = this.views.get(line.event.id);
    const started = this.logger ? performance.now() : 0;
    if (existing) {
      existing.update(rel, env, force);
      if (this.logger) this.markDom(line, started, performance.now());
      return existing.root;
    }
    let view: LineView | undefined;
    if (retiredByShape) {
      const bucket = retiredByShape.get(lineViewShape(line));
      if (bucket && bucket.length > 0) {
        const candidate = bucket.pop()!;
        if (candidate.rebind(line)) view = candidate;
        else bucket.push(candidate);
      }
    }
    if (!view) view = this.viewPool.acquire(line);
    this.views.set(line.event.id, view);
    this.overlay.attach(view.root);
    view.update(rel, env, true);
    if (line.stacks) this.place(view, env, rel);
    if (this.logger) this.markDom(line, started, performance.now());
    return view.root;
  }

  /** Collision handling for unpositioned lines (lines already on screen keep their place). */
  private place(view: LineView, env: LineEnv, rel: number): void {
    const measured = view.measure(env.layout, env.bottomInset ?? env.layout.bottomInset ?? 0);
    if (measured.bottom - measured.top <= 0) return;
    const border = Math.max(0, ...evalStates(view.line, rel, env.styles).map((s) => Math.max(s.xbord, s.ybord))) * env.borderScale;
    const box = inflate(measured, border);
    const layer = view.line.event.layer;
    const shift = collisionShift(box, layer, stackDirection(view.line.an), [...this.placed.values()]);
    if (shift !== 0) {
      view.shiftY = shift;
      view.update(rel, env, true);
    }
    this.placed.set(view.line.event.id, { layer, box: { ...box, top: box.top + shift, bottom: box.bottom + shift } });
  }

  clear(preserveSprites = false): void {
    this.cancelPrepare();
    this.diagnosticSample = null;
    this.pendingReadyEpoch = -1;
    this.pendingReadyGeneration = -1;
    for (const v of this.views.values()) v.destroy();
    this.views.clear();
    this.viewPool.clear();
    this.placed.clear();
    this.stripCanvas.hide();
    this.stripLines = 0;
    this.canvas.clear(preserveSprites);
    this.ahead.clear();
    this.canvasOn = false;
    this.canvasLines = 0;
  }

  /** Releases the canvases too (the renderer unmounts). */
  dispose(): void {
    this.clear();
    if (this.parseChannel) {
      this.parseChannel.port1.close();
      this.parseChannel.port2.close();
      this.parseChannel = null;
    }
    this.ahead.dispose();
    this.canvas.destroy();
  }
}
