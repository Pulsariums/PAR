import type { PreparedLine } from '../anim/Prepared';
import { releaseParsed } from '../parser/EventParser';
import type { AssEvent } from '../types/script';

import { msOf } from './time';

/**
 * Visible-line queries in O(log n + k) on INTEGER milliseconds (see `time.ts`): visible <=> startMs <= t < endMs.
 * Lines are sorted by start and scanned back by the longest duration. A line with end <= start is never visible.
 */
/** Above this many events a full script prepares its lines when they are first needed (see `Timeline.lazy`). */
export const LAZY_PREPARE_LINES = 20000;
/** Lines longer than this are kept aside, so one long sign does not make every query scan from the start of the file. */
const LONG_MS = 60_000;
/** Past about this many prepared lines a lazy timeline lets go of lines far from every time asked about (prepared again on return):
 * without it, playing a 100k-line script through kept every line it ever drew. */
const KEEP_LINES = 4096;
const KEEP_BEHIND_MS = 5_000;
const KEEP_AHEAD_MS = 600_000;
/** Most lines `prepareAhead` prepares past the playhead. */
const AHEAD_LINES = 3000;
/** Window updates prepare this many added lines near the playhead synchronously; the rest are prepared lazily on first query. */
const WINDOW_SYNC_PREPARE = 128;

export class Timeline {
  /** Prepared lines by sorted position; a lazy timeline fills them on first use. */
  private lines: (PreparedLine | undefined)[];
  private events: AssEvent[];
  private prep: ((e: AssEvent) => PreparedLine) | null;
  private starts: number[];
  private ends: number[];
  private maxDuration: number;
  /** Sorted positions of lines longer than `LONG_MS` (checked on every query, not reached by the backward scan). */
  private long: number[];
  private lastT = -1;
  private lastOut: PreparedLine[] = [];
  /** Positions a lazy timeline has prepared, and the count at which the next sweep runs. */
  private made: number[] = [];
  private sweepAt = KEEP_LINES;
  /** Earliest and latest time asked about since the last sweep (the playhead and the planner's look ahead). */
  private askedLo = Infinity;
  private askedHi = -Infinity;

  constructor(lines: readonly PreparedLine[]);
  constructor(lines: readonly PreparedLine[] | null, events: readonly AssEvent[], prep: (e: AssEvent) => PreparedLine);
  constructor(lines: readonly PreparedLine[] | null, events?: readonly AssEvent[], prep?: (e: AssEvent) => PreparedLine) {
    const evs = lines ? lines.map((l) => l.event) : events!;
    const n = evs.length;
    const order = new Array<number>(n);
    const s0 = new Array<number>(n);
    for (let i = 0; i < n; i++) { order[i] = i; s0[i] = msOf(evs[i].start); }
    order.sort((a, b) => s0[a] - s0[b] || evs[a].index - evs[b].index);
    const ls = new Array<PreparedLine | undefined>(n);
    const sorted = new Array<AssEvent>(n);
    const starts = new Array<number>(n);
    const ends = new Array<number>(n);
    const long: number[] = [];
    let maxDuration = 0;
    for (let i = 0; i < n; i++) {
      const k = order[i];
      sorted[i] = evs[k];
      ls[i] = lines ? lines[k] : undefined;
      starts[i] = s0[k];
      ends[i] = msOf(evs[k].end);
      const dur = ends[i] - starts[i];
      if (dur > LONG_MS) long.push(i);
      else if (dur > maxDuration) maxDuration = dur;
    }
    this.lines = ls;
    this.events = sorted;
    this.prep = lines ? null : prep!;
    this.starts = starts;
    this.ends = ends;
    this.maxDuration = maxDuration;
    this.long = long;
  }

  /**
   * Incremental window update: drops `removed` event indexes, merges `added` events in start order (existing prepared
   * lines keep their identity), and leaves the rest lazy. Returns the lines prepared synchronously near `focusMs`.
   */
  merge(
    added: Iterable<AssEvent>,
    removed: readonly number[],
    prep: (e: AssEvent) => PreparedLine,
    opts: { focusMs?: number; syncLimit?: number } = {},
  ): PreparedLine[] {
    const add: AssEvent[] = [];
    for (const e of added) add.push(e);
    const addEntries = add.map((e) => ({ e, s: msOf(e.start), end: msOf(e.end) }));
    addEntries.sort((a, b) => a.s - b.s || a.e.index - b.e.index);
    const addedIds = addEntries.length ? new Set<number>() : null;
    for (const ent of addEntries) addedIds!.add(ent.e.index);
    const removedSet = removed.length ? new Set(removed) : null;

    const syncLimit = Math.max(0, opts.syncLimit ?? WINDOW_SYNC_PREPARE);
    const fresh: PreparedLine[] = [];
    const preparedAt = new Map<number, PreparedLine>();
    if (addEntries.length && syncLimit > 0) {
      const focus = opts.focusMs ?? 0;
      let from = 0;
      if (addEntries.length > syncLimit) {
        let lo = 0;
        let hi = addEntries.length;
        while (lo < hi) {
          const m = (lo + hi) >> 1;
          if (addEntries[m].s < focus) lo = m + 1;
          else hi = m;
        }
        from = Math.max(0, Math.min(addEntries.length - syncLimit, lo - (syncLimit >> 1)));
      }
      const to = Math.min(addEntries.length, from + syncLimit);
      for (let k = from; k < to; k++) {
        const line = prep(addEntries[k].e);
        preparedAt.set(k, line);
        fresh.push(line);
      }
    }

    const oldEvents = this.events;
    const oldLines = this.lines;
    const oldStarts = this.starts;
    const oldEnds = this.ends;
    const n0 = oldEvents.length;
    const events: AssEvent[] = [];
    const lines: (PreparedLine | undefined)[] = [];
    const starts: number[] = [];
    const ends: number[] = [];
    const long: number[] = [];
    let maxDuration = 0;
    const push = (ev: AssEvent, s: number, en: number, line: PreparedLine | undefined): void => {
      const pos = events.length;
      events.push(ev);
      lines.push(line);
      starts.push(s);
      ends.push(en);
      const dur = en - s;
      if (dur > LONG_MS) long.push(pos);
      else if (dur > maxDuration) maxDuration = dur;
    };
    let i = 0;
    let a = 0;
    while (i < n0 || a < addEntries.length) {
      while (i < n0 && ((removedSet?.has(oldEvents[i].index) ?? false) || (addedIds?.has(oldEvents[i].index) ?? false))) i++;
      if (a >= addEntries.length) {
        if (i >= n0) break;
        push(oldEvents[i], oldStarts[i], oldEnds[i], oldLines[i]);
        i++;
        continue;
      }
      const ent = addEntries[a];
      if (i >= n0) {
        push(ent.e, ent.s, ent.end, preparedAt.get(a));
        a++;
        continue;
      }
      const oe = oldEvents[i];
      if (oldStarts[i] < ent.s || (oldStarts[i] === ent.s && oe.index < ent.e.index)) {
        push(oe, oldStarts[i], oldEnds[i], oldLines[i]);
        i++;
      } else {
        push(ent.e, ent.s, ent.end, preparedAt.get(a));
        a++;
      }
    }
    this.events = events;
    this.lines = lines;
    this.starts = starts;
    this.ends = ends;
    this.long = long;
    this.maxDuration = maxDuration;
    this.prep = prep;
    this.lastT = -1;
    this.lastOut = [];
    this.made = [];
    this.sweepAt = KEEP_LINES;
    this.askedLo = Infinity;
    this.askedHi = -Infinity;
    return fresh;
  }

  /**
   * The same timeline with some events replaced by events of the same times (a text edit): no sort, the order stands.
   * Unchanged lines keep their prepared line; replaced ones are prepared again on first use.
   */
  swapped(swaps: ReadonlyMap<AssEvent, AssEvent>, prep: (e: AssEvent) => PreparedLine): Timeline {
    const t = Object.create(Timeline.prototype) as Timeline;
    const events = this.events.slice();
    const lines = this.lines.slice();
    const self = t as unknown as { events: AssEvent[]; lines: (PreparedLine | undefined)[]; prep: (e: AssEvent) => PreparedLine; starts: number[]; ends: number[]; maxDuration: number; long: number[]; lastT: number; lastOut: PreparedLine[] };
    // A swapped event keeps its start: its place is found by binary search, not by walking 100k events.
    for (const [old, n] of swaps) {
      const s = msOf(old.start);
      let lo = 0, hi = this.starts.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (this.starts[m] < s) lo = m + 1; else hi = m; }
      let i = lo;
      while (i < events.length && this.starts[i] === s && events[i] !== old) i++;
      if (i >= events.length || events[i] !== old) i = events.indexOf(old);
      if (i < 0) continue;
      events[i] = n;
      lines[i] = undefined;
    }
    Object.assign(self, { events, lines, prep, starts: this.starts, ends: this.ends, maxDuration: this.maxDuration, long: this.long, lastT: -1, lastOut: [], made: this.made.slice(), sweepAt: this.sweepAt });
    return t;
  }

  /** Events only: every line is prepared when a query first returns it (libass parses an event when it renders it). */
  static lazy(events: readonly AssEvent[], prep: (e: AssEvent) => PreparedLine): Timeline {
    return new Timeline(null, events, prep);
  }

  private at(i: number): PreparedLine {
    const l = this.lines[i];
    if (l) return l;
    const p = (this.lines[i] = this.prep!(this.events[i]));
    this.made.push(i);
    return p;
  }

  /** See `KEEP_LINES`: the playhead and the planner, which asks about times ahead of it, both count as asked. */
  private sweep(aMs: number, bMs: number): void {
    if (aMs < this.askedLo) this.askedLo = aMs;
    if (bMs > this.askedHi) this.askedHi = bMs;
    if (this.made.length <= this.sweepAt) return;
    const lo = this.askedLo - KEEP_BEHIND_MS, hi = this.askedHi + KEEP_AHEAD_MS;
    [this.askedLo, this.askedHi] = [aMs, bMs];
    const keep: number[] = [];
    for (const i of this.made) {
      if (!this.lines[i]) continue;
      if (this.ends[i] < lo || this.starts[i] > hi) {
        this.lines[i] = undefined;
        releaseParsed(this.events[i]);
      }
      else keep.push(i);
    }
    this.made = keep;
    this.sweepAt = keep.length + KEEP_LINES;
  }

  /** All lines, sorted by start (prepares every line of a lazy timeline). */
  get all(): readonly PreparedLine[] {
    for (let i = 0; i < this.lines.length; i++) this.at(i);
    this.sweepAt = Math.max(this.sweepAt, this.made.length * 2);
    return this.lines as PreparedLine[];
  }

  get size(): number {
    return this.lines.length;
  }

  /** Lines prepared so far (all of an eager timeline), unordered use. */
  preparedLines(): PreparedLine[] {
    const out: PreparedLine[] = [];
    for (const l of this.lines) if (l) out.push(l);
    return out;
  }

  /** First index with start > t. */
  private upper(t: number): number {
    let lo = 0;
    let hi = this.starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.starts[mid] <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Start of the line in integer ms (what `visibleAt` compares). */
  startMs(l: PreparedLine): number {
    return msOf(l.event.start);
  }

  /** How many lines start in (`aMs`, `bMs`] (none is prepared). */
  startCount(aMs: number, bMs: number): number {
    return Math.max(0, this.upper(bMs) - this.upper(aMs));
  }

  /**
   * Prepares (parses) lines starting in (`aMs`, `bMs`] until the clock passes `untilMs`, one line at a time, so the look-ahead can
   * spend a few milliseconds per slice on it. An opening adds over 100 lines in one frame; prepared in that frame, their override
   * tags took 36 to 42 ms of it (RTX 4060 laptop, Edge trace, 2026-12-29).
   */
  prepareAhead(aMs: number, bMs: number, untilMs: number): boolean {
    if (!this.prep) return true;
    this.sweep(aMs, bMs);
    // Held lines cost memory until the playhead passes them: at most `AHEAD_LINES`. Yomi no Tsugai 15 starts 1585 lines between 21.5
    // and 21.75 s; with 600 the rest were prepared in the look-ahead slice that needed them (a 49 ms frame on an RTX 4060 laptop, 2026-12-30).
    const i0 = this.upper(aMs);
    for (let i = i0, e = Math.min(this.upper(bMs), i0 + AHEAD_LINES); i < e; i++) {
      if (this.lines[i]) continue;
      if (performance.now() >= untilMs) return false;
      this.at(i);
    }
    return true;
  }

  /** Prepares every unprepared line starting in (`aMs`, `bMs`] until the clock passes `untilMs` (no per-call line cap). */
  prepareRange(aMs: number, bMs: number, untilMs: number): boolean {
    if (!this.prep) return true;
    this.sweep(aMs, bMs);
    const i0 = this.upper(aMs), e = this.upper(bMs);
    for (let i = i0; i < e; i++) {
      if (this.lines[i]) continue;
      if (performance.now() >= untilMs) return false;
      this.at(i);
    }
    return true;
  }

  /** True when a lazy timeline still has unprepared lines starting in (`aMs`, `bMs`] (beyond `prepareAhead`'s per-call cap). */
  hasUnprepared(aMs: number, bMs: number): boolean {
    if (!this.prep) return false;
    const i0 = this.upper(aMs), e = this.upper(bMs);
    for (let i = i0; i < e; i++) if (!this.lines[i]) return true;
    return false;
  }

  /** Lines starting in (`aMs`, `bMs`], in start order (what is about to appear). */
  startingIn(aMs: number, bMs: number): PreparedLine[] {
    if (this.prep) this.sweep(aMs, bMs);
    const out: PreparedLine[] = [];
    for (let i = this.upper(aMs), e = this.upper(bMs); i < e; i++) out.push(this.at(i));
    return out;
  }

  /** Lines with `startMs <= tMs < endMs`, ordered by (layer, file order). `tMs` is an integer. */
  visibleAt(tMs: number): PreparedLine[] {
    if (tMs === this.lastT) return this.lastOut;
    if (this.prep) this.sweep(tMs, tMs);
    const out: PreparedLine[] = [];
    const end = this.upper(tMs);
    const begin = this.upper(tMs - this.maxDuration);
    for (let i = Math.max(0, begin - 1); i < end; i++) {
      if (this.starts[i] <= tMs && tMs < this.ends[i] && this.ends[i] - this.starts[i] <= LONG_MS) out.push(this.at(i));
    }
    for (const i of this.long) {
      if (this.starts[i] > tMs) break;
      if (tMs < this.ends[i]) out.push(this.at(i));
    }
    out.sort((a, b) => a.event.layer - b.event.layer || a.event.index - b.event.index);
    this.lastT = tMs;
    this.lastOut = out;
    return out;
  }
}
