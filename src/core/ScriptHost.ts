import type { FontManager } from '../fonts/FontManager';
import { isDrawingOnlyText, scanUsage } from '../fonts/usage';
import { parseScript } from '../parser/ScriptParser';
import { isSubtitleSource, type SourceScript, type SubtitleSource } from '../source/types';
import type { AssEvent, AssStyle, ParsedScript, ScriptInfo } from '../types/script';

import type { Scene } from './Scene';
import { patchScript, type ScriptPatch } from './patch';
import { isScriptLines, lineIndexOf, patchLines, type LineIndex, type ScriptLines } from './scriptLines';
import { msOf } from './time';
import { LAZY_PREPARE_LINES } from './Timeline';
import { WindowFeed, type SourceStatsReport } from './WindowFeed';

export interface HostDeps {
  scene(): Scene;
  fonts: FontManager;
  windowSeconds(): number;
  timeMs(): number;
  /** The window or the script changed: redraw the current time (false: changed only ahead of the playhead). */
  changed(redraw?: boolean): void;
  /** A new script is being loaded: reset the missing-font decision. */
  reset(): void;
  error(e: unknown): void;
}

const EMPTY: SourceStatsReport = { windowEvents: 0, windowRange: null, loading: false, bytesRead: 0, decodeMs: 0, indexMs: 0 };

/**
 * Where the loaded script lives: either parsed whole (a text, the classic path) or behind a `WindowFeed` (a `SubtitleSource`:
 * only a sliding window of events exists in memory). The renderer only talks to this class.
 */
const isEmptyLines = (lines: readonly string[]): boolean => lines.length === 0 || (lines.length === 1 && lines[0] === '');

export class ScriptHost {
  private full: ParsedScript | null = null;
  /** The text `full` was parsed from (an edit of a few lines is patched, see `patchScript`). */
  private text: string | null = null;
  /** The loaded line document (when the script came as lines) and where its dialogue lines are. */
  private lines: { doc: ScriptLines } | null = null;
  private lineIndex: LineIndex | null = null;
  private feed: WindowFeed | null = null;
  private win: SourceScript | null = null;
  private ready = false;
  private token = 0;
  private diagnosticsEnabled = false;
  private windowPrepareTotalMs = 0;
  private pending: { feed: WindowFeed; win: SourceScript; token: number; fontText: string | null; fontReady: boolean; skipFirstUpdate: boolean } | null = null;

  setDiagnostics(enabled: boolean): void {
    this.diagnosticsEnabled = enabled;
    this.windowPrepareTotalMs = 0;
    this.feed?.setDiagnostics(enabled);
    this.pending?.feed.setDiagnostics(enabled);
  }

  /** Readiness means coverage at this time, not merely a completed source read. */
  covers(tMs: number): boolean {
    if (this.pending) return this.pending.fontReady && this.pending.feed.covers(tMs);
    return !this.feed || (this.ready && this.feed.covers(tMs));
  }

  constructor(private readonly d: HostDeps) {}

  get info(): ScriptInfo | null { return this.pending?.win.info ?? this.full?.info ?? this.win?.info ?? null; }
  get styles(): Map<string, AssStyle> { return this.pending?.win.styles ?? this.full?.styles ?? this.win?.styles ?? new Map(); }

  /** Duration of the loaded source, seconds; zero when none is loaded. */
  get sourceDuration(): number { return this.pending?.feed.source.duration ?? this.feed?.source.duration ?? this.full?.events.reduce((m, e) => Math.max(m, e.end), 0) ?? 0; }
  get script(): ParsedScript | null {
    if (this.full) return this.full;
    return this.win ? { ...this.win, events: this.feed ? [...this.feed.events] : [] } : null;
  }

  /** Loads a text (parsed whole), a `SubtitleSource` (windowed) or nothing. */
  load(input: string | SubtitleSource | ScriptLines | null): void {
    this.token++;
    this.pending?.feed.dispose();
    this.pending = null;
    const { scene, fonts } = this.d;
    if (isSubtitleSource(input)) { this.text = null; this.lines = null; return this.loadSource(input); }
    let text: string | null;
    if (isScriptLines(input)) {
      // A line document: an edit since the loaded one re-parses only its lines, and the text is never joined for it.
      const prev = this.lines;
      const edits = prev && this.full && !this.feed && this.lineIndex ? input.editsSince?.(prev.doc.id) ?? null : null;
      const patch = edits && prev && this.lineIndex ? patchLines(this.lineIndex, this.full!, prev.doc.lines, input.lines, edits) : null;
      if (patch) {
        this.lines = { doc: input };
        this.text = null;
        return this.applyPatch(patch);
      }
      // Parsed from the lines themselves: a joined copy (60 MB for a 30 MB file) would stay alive through every event's text.
      text = null;
    } else text = input || null;
    const src: string | readonly string[] | null = isScriptLines(input) ? (isEmptyLines(input.lines) ? null : input.lines) : text;
    const patch = !isScriptLines(input) && text && this.full && this.text && !this.feed ? patchScript(this.text, this.full, text) : null;
    this.text = text;
    this.lines = isScriptLines(input) ? { doc: input } : null;
    if (patch) return this.applyPatch(patch);
    this.feed?.dispose();
    [this.feed, this.win, this.full, this.ready] = [null, null, src ? parseScript(src) : null, false];
    this.lineIndex = this.lines && this.full ? lineIndexOf(this.lines.doc.lines, this.full) : null;
    scene().setScript(this.full);
    this.d.reset();
    // A large script is not prepared up front (see `Timeline.lazy`): its fonts come from a scan of the events.
    const big = !!this.full && this.full.events.length > LAZY_PREPARE_LINES;
    fonts.setScript(src, big ? [] : scene().prepared, this.styles, false, big ? scanUsage(this.full!.events, this.styles) : undefined);
  }

  /** A few changed lines: the other events keep their prepared lines and their sprites, the fonts only learn the new lines. */
  private applyPatch(patch: ScriptPatch): void {
    this.full = patch.script;
    this.d.scene().setScript(this.full, true, true, patch.swaps);
    if (patch.added.length) this.d.fonts.extendUsage(scanUsage(patch.added, this.styles));
  }

  private loadSource(src: SubtitleSource): void {
    const token = this.token;
    // The window size is read here, at source load: `windowSeconds` (whose default follows `warmRangeSeconds`, see `options.ts`)
    // therefore does not resize an ACTIVE window feed when either option changes later — the new size applies to the next load.
    const feed = new WindowFeed(src, { onChange: (a, r, c) => this.onWindow(a, r, feed, c === true), onError: (e) => this.d.error(e) }, this.d.windowSeconds());
    feed.setDiagnostics(this.diagnosticsEnabled);
    const win = src.script;
    this.pending = { feed, win, token, fontText: null, fontReady: false, skipFirstUpdate: true };
    this.d.reset();
    this.d.fonts.setScript(null, [], win.styles, true);
    const finishFonts = (text: string | null): void => {
      const p = this.pending;
      if (!p || p.token !== token || token !== this.token) { feed.dispose(); return; }
      p.fontText = text;
      p.fontReady = true;
      this.d.fonts.setScript(text, [], win.styles, true);
      this.commitPending();
    };
    (src.fontSection?.() ?? Promise.resolve(null)).then(finishFonts, () => finishFonts(null));
  }

  /** The renderer made a new Scene (container changed): hand it the current content. */
  bind(preserveSprites = false): void {
    const scene = this.d.scene();
    scene.setScript(this.full, preserveSprites);
    if (this.feed) {
      const f = this.feed;
      scene.covers = (t) => this.ready && f.covers(t);
      scene.setWindow(f.events, f.events, [], this.win!, this.d.timeMs());
    }
  }

  /** Called on every draw with the integer ms about to be drawn. */
  update(tMs: number): void {
    if (this.pending) {
      const p = this.pending;
      if (p.skipFirstUpdate && tMs === 0) p.skipFirstUpdate = false;
      else p.feed.update(tMs);
      this.commitPending(tMs);
      return;
    }
    if (this.ready) this.feed?.update(tMs);
  }

  /** Loads all events of a parsed text source: preparation can then walk the whole timeline. */
  prepareSource(tMs: number): void {
    if (this.full && !this.feed) {
      if (!this.ready) { this.ready = true; this.d.changed(); }
      return;
    }
    if (this.ready) this.feed?.prepare(tMs);
  }

  stats(): SourceStatsReport {
    const feed = this.pending?.feed ?? this.feed;
    if (feed) return { ...feed.stats(), ...(this.diagnosticsEnabled ? { windowPrepareTotalMs: this.windowPrepareTotalMs } : {}) };
    return { ...EMPTY, windowEvents: this.full?.events.length ?? 0 };
  }

  dispose(): void { this.drop(); }

  private onWindow(added: AssEvent[], removed: number[], feed: WindowFeed, coveredBefore = false): void {
    if (feed === this.feed) {
      if (!this.win) return;
      const start = this.diagnosticsEnabled ? performance.now() : 0;
      const nowMs = this.d.timeMs();
      this.d.scene().setWindow(feed.events, added, removed, this.win, nowMs);
      this.updateFonts(added, added.length, this.win.styles, removed, nowMs, () => this.feed === feed);
      if (this.diagnosticsEnabled) this.windowPrepareTotalMs += performance.now() - start;
      // A read that only extends the window ahead of a playhead the old range already covered adds nothing to the current
      // frame: forcing a synchronous redraw there duplicated a frame in the middle of the window-update task.
      this.d.changed(!coveredBefore || feed.source.supportsCoalesce !== true);
      return;
    }
    if (this.pending?.feed === feed) this.commitPending(this.d.timeMs(), removed);
  }

  /** Holds the pre-change window numbers: >512 events are split into urgent (around now) and a queued rest. */
  private updateFonts(
    events: Iterable<AssEvent>, count: number, styles: Map<string, AssStyle>,
    removed: readonly number[], nowMs: number, alive: () => boolean,
  ): void {
    if (count <= 512) {
      this.d.fonts.extendUsage(scanUsage(events, styles), removed);
      return;
    }
    const urgent: AssEvent[] = [];
    const rest: AssEvent[] = [];
    for (const e of events) {
      // Vector-only lines have no glyphs to account for; skipping them here saves parsing thousands of tags in dense strips.
      if (e.text.includes('\\p') && isDrawingOnlyText(e.text)) continue;
      const s = msOf(e.start);
      const en = msOf(e.end);
      if (s <= nowMs + 1000 && en >= nowMs - 500) urgent.push(e);
      else rest.push(e);
    }
    this.d.fonts.extendUsage(scanUsage(urgent, styles), removed);
    if (rest.length > 0) {
      // Scan a chunk per task: the whole rest in one microtask (thousands of coalesced lines) delayed the frame that the
      // window arrived for; font usage is only needed once those far lines come near the playhead.
      const CHUNK = 512;
      let at = 0;
      const step = (): void => {
        if (!alive()) return;
        const end = Math.min(rest.length, at + CHUNK);
        this.d.fonts.extendUsage(scanUsage(rest.slice(at, end), styles), []);
        at = end;
        if (at < rest.length) setTimeout(step, 0);
      };
      setTimeout(step, 0);
    }
  }

  private commitPending(tMs = this.d.timeMs(), removed: readonly number[] = []): void {
    const p = this.pending;
    if (!p) return;
    if (p.token !== this.token) { p.feed.dispose(); this.pending = null; return; }
    if (!p.fontReady || !p.feed.covers(tMs)) return;
    this.pending = null;
    this.feed?.dispose();
    [this.feed, this.win, this.full, this.ready] = [p.feed, p.win, null, true];
    const start = this.diagnosticsEnabled ? performance.now() : 0;
    this.bind(true);
    this.updateFonts(p.feed.events, p.feed.size, p.win.styles, removed, tMs, () => this.ready && !!this.win);
    if (this.diagnosticsEnabled) this.windowPrepareTotalMs += performance.now() - start;
    this.d.changed();
  }

  private drop(): void {
    this.windowPrepareTotalMs = 0;
    this.token++;
    this.pending?.feed.dispose();
    this.pending = null;
    this.feed?.dispose();
    [this.feed, this.win, this.full, this.ready] = [null, null, null, false];
  }
}
