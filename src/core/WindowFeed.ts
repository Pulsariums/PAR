import type { ReadWindowOptions, SourceStats, SubtitleSource } from '../source/types';
import type { AssEvent } from '../types/script';

import { msOf } from './time';

export interface SourceStatsReport {
  /** Events held in memory right now. */
  windowEvents: number;
  /** Loaded time range [from, to) in seconds, or null before the first window arrived. */
  windowRange: [number, number] | null;
  /** A read is in flight. */
  loading: boolean;
  bytesRead: number;
  decodeMs: number;
  indexMs: number;
  /** Opt-in cumulative main-thread arrival work; not asynchronous read latency. */
  windowApplyTotalMs?: number;
  windowPrepareTotalMs?: number;
}

/** After a seek / at the start: the first read only covers the frames about to be shown (ms). */
const QUICK_BACK = 100;
const QUICK_AHEAD = 300;
/** Dense windows are capped by the events/bytes they hold (the window length derives from the measured rate). */
const EVENT_BUDGET = 6000;
const BYTE_BUDGET = 6 << 20;

export interface FeedHooks {
  /** The window changed: events added / removed (by `index`); `coveredBefore` says the playhead was already inside the old range. */
  onChange(added: AssEvent[], removed: number[], coveredBefore?: boolean): void;
  onError(e: unknown): void;
}

interface PendingReq {
  id: number;
  a: number;
  b: number;
  minStartMs?: number;
  ac: AbortController;
  startedAt: number;
}

interface Piece {
  a: number;
  b: number;
  minStartMs?: number;
}

/**
 * Sliding window over a `SubtitleSource`: keeps events for [t - back, t + ahead] (ms, `windowSeconds` = back + ahead, 1/6 back),
 * refills ahead in slices before the playhead gets there (a seek first loads only the next 0.5 s), cancels reads a seek made stale, and evicts what fell behind.
 * `covers(t)` tells the renderer whether the lines at `t` are really loaded: when they are not (after a seek) it draws nothing
 * instead of the wrong lines. Every compare is on integer ms (see `time.ts`).
 *
 * Dense scripts shrink the window from the measured events/bytes per second so memory stays within the event/byte budget;
 * sparse scripts keep the configured window, quick seek and slice sizes. Forward growth reads only the missing suffix
 * (`minStartMs` lets sources skip long events already loaded).
 */
export class WindowFeed {
  private readonly ev = new Map<number, AssEvent>();
  private lo = 0;
  private hi = 0;
  private has = false;
  private reqs: PendingReq[] = [];
  private seq = 0;
  private dead = false;
  private retryAt = 0;
  private lastT = 0;
  /** Base (sparse) sizes from `windowSeconds`. */
  private readonly fullTotal: number;
  private readonly baseBack: number;
  private readonly baseAhead: number;
  private readonly baseSlice: number;
  /** Current effective sizes (base unless the measured density exceeds the budget). */
  private back: number;
  private ahead: number;
  private slice: number;
  private quickBack = QUICK_BACK;
  private quickAhead = QUICK_AHEAD;
  private adaptive = false;
  /** Wall time of the last delivered read; a coalescing worker source needs an earlier refill when reads are slow. */
  private lastReadMs = 0;
  private quickShort = false;
  private lastQuickLead = 0;
  private diagnosticsEnabled = false;
  private applyTotalMs = 0;

  setDiagnostics(enabled: boolean): void {
    this.diagnosticsEnabled = enabled;
    this.applyTotalMs = 0;
  }

  constructor(readonly source: SubtitleSource, private readonly hooks: FeedHooks, windowSeconds = 12) {
    const total = Math.max(1000, Math.round(windowSeconds * 1000));
    this.fullTotal = total;
    this.baseBack = Math.round(total / 6);
    this.baseAhead = total - this.baseBack;
    this.baseSlice = Math.max(1000, Math.round(this.baseAhead / 4));
    this.back = this.baseBack;
    this.ahead = this.baseAhead;
    this.slice = this.baseSlice;
  }

  /** Current events (live iterable; no copy on each window update). */
  get events(): Iterable<AssEvent> { return this.ev.values(); }
  get size(): number { return this.ev.size; }

  covers(tMs: number): boolean { return this.has && tMs >= this.lo && tMs < this.hi; }

  /** How much look-ahead must remain before the next read starts (larger when reads are measured slow). */
  private refillLead(): number {
    if (!this.source.supportsCoalesce || !(this.lastReadMs > 0)) return this.ahead / 2;
    // Start the next read early enough that it always extends the window by a healthy slice: a read started right at
    // `hi - t ≈ ahead` extended by about a millisecond, and its tiny latency then collapsed the lead and starved frames.
    const minExtension = Math.min(80, Math.max(1, Math.floor(this.ahead / 10)));
    return Math.max(1, this.ahead - minExtension);
  }

  /** Forward extension per read: a coalescing worker source pays per event, so keep slices bounded. */
  private forwardSlice(): number {
    if (!this.source.supportsCoalesce) return this.slice;
    return Math.max(1, Math.min(this.slice, Math.round(this.ahead / 8)));
  }

  /**
   * Initial read around an uncovered playhead. Coalescing worker reads cost per event, so the quick window stays modest
   * (enough for the playhead to survive the next forward slice) and only grows when the last one failed to cover it.
   */
  private quickWindow(tMs: number): [number, number] {
    if (!this.source.supportsCoalesce) return [tMs - this.quickBack, tMs + this.quickAhead];
    const base = Math.min(this.ahead, Math.max(420, Math.min(this.quickAhead, 560)));
    let lead = base;
    if (this.quickShort) {
      const grow = Math.ceil((Math.max(this.lastQuickLead, this.lastReadMs) * 1.5 + 60) / 10) * 10;
      lead = Math.min(this.ahead, Math.max(base, grow));
    }
    this.lastQuickLead = lead;
    return [tMs, tMs + lead];
  }

  /** Called with the current time on every draw: plans the next read. Cheap when nothing is due. */
  update(tMs: number): void {
    if (this.dead || performance.now() < this.retryAt) return;
    if (this.has && (this.adaptive || tMs - this.back - this.lo >= 1000)) this.evict(tMs);
    // Last seek wins: a seek (a jump far from the previous time, or any backward move) cancels the reads it left behind;
    // an ordinary forward playback step does not, so a dense scene never abort-reads in a loop while the playhead
    // waits for the next window.
    const prevT = this.lastT;
    const backward = tMs < prevT;
    const seek = backward || tMs - prevT > Math.max(1000, this.quickAhead * 2);
    if (this.reqs.length && seek) {
      for (const r of this.reqs) r.ac.abort();
      this.reqs = [];
    }
    const pending = this.reqs.length > 0;
    const inReq = this.reqs.some((r) => r.a <= tMs && tMs < r.b);
    this.lastT = tMs;
    if (!this.covers(tMs)) {
      if (!inReq && !pending) {
        const [a, b] = this.quickWindow(tMs);
        this.load(a, b);
      }
    } else if (pending) return;
    else if (this.hi - tMs < this.refillLead() && this.hi < msOf(this.source.duration) + 1) this.load(this.hi, Math.min(tMs + this.ahead, this.hi + this.forwardSlice()));
    else if (backward && tMs - this.lo < this.back / 8 && this.lo > 0) this.load(tMs - this.back, this.lo);
  }

  /** Moves the loaded window to a preparation point without waiting for the playhead. */
  prepare(tMs: number): void {
    if (this.dead || performance.now() < this.retryAt) return;
    const a = Math.max(0, tMs - this.back);
    const b = Math.min(msOf(this.source.duration) + 1, tMs + this.ahead);
    if (this.covers(tMs) && this.lo <= a && this.hi >= b) return;
    const busy = this.reqs.some((r) => r.a <= b && r.b >= a);
    if (!busy) this.load(a, b);
  }

  stats(): SourceStatsReport {
    const s: SourceStats = this.source.stats?.() ?? { bytesRead: 0, decodeMs: 0 };
    return {
      windowEvents: this.ev.size, windowRange: this.has ? [this.lo / 1000, this.hi / 1000] : null, loading: this.reqs.length > 0,
      bytesRead: s.bytesRead, decodeMs: s.decodeMs, indexMs: s.indexMs ?? 0,
      ...(this.diagnosticsEnabled ? { windowApplyTotalMs: this.applyTotalMs } : {}),
    };
  }

  dispose(): void {
    this.dead = true;
    for (const r of this.reqs) r.ac.abort();
    this.reqs = [];
    this.source.close?.();
  }

  /** Missing parts of [a, b] relative to the loaded range. A forward suffix is requested with `minStartMs`. */
  private missing(a: number, b: number): Piece[] {
    if (!this.has || !(a <= this.hi && b >= this.lo)) return [{ a, b }];
    const out: Piece[] = [];
    if (a < this.lo) out.push({ a, b: Math.min(b, this.lo) });
    if (b > this.hi) {
      const rs = Math.max(a, this.hi);
      if (b > rs) out.push({ a: rs, b, minStartMs: rs });
    }
    return out;
  }

  private load(a: number, b: number): void {
    a = Math.max(0, a);
    if (!(b > a)) return;
    for (const r of this.reqs) r.ac.abort();
    this.reqs = [];
    for (const p of this.missing(a, b)) this.start(p.a, p.b, p.minStartMs);
  }

  private start(a: number, b: number, minStartMs: number | undefined): void {
    const ac = new AbortController();
    const req: PendingReq = { id: ++this.seq, a, b, minStartMs, ac, startedAt: performance.now() };
    this.reqs.push(req);
    const coalesce = this.source.supportsCoalesce === true;
    const opts: ReadWindowOptions | undefined = minStartMs !== undefined || coalesce
      ? { ...(minStartMs !== undefined ? { minStartMs } : {}), ...(coalesce ? { coalesce: true } : {}) }
      : undefined;
    const fail = (e: unknown): void => {
      const i = this.reqs.indexOf(req);
      if (i !== -1) this.reqs.splice(i, 1);
      if (this.dead || ac.signal.aborted) return;
      this.retryAt = performance.now() + 1000;
      this.hooks.onError(e);
    };
    let p: Promise<AssEvent[]>;
    try {
      p = this.source.readWindow(a / 1000, b / 1000, ac.signal, opts);
    } catch (e) {
      fail(e);
      return;
    }
    p.then((events) => {
      const i = this.reqs.indexOf(req);
      if (i === -1) return;
      this.reqs.splice(i, 1);
      if (this.dead || ac.signal.aborted) return;
      this.lastReadMs = performance.now() - req.startedAt;
      this.apply(req.a, req.b, events);
    }, fail);
  }

  /** Derives the effective window from what the last read returned (event count and estimated held bytes per second). */
  private updateBudget(a: number, b: number, events: readonly AssEvent[]): void {
    const durSec = Math.max(0.001, (b - a) / 1000);
    let bytes = 0;
    for (const e of events) bytes += e.text.length * 2 + 96;
    const evRate = events.length / durSec;
    const byteRate = bytes / durSec;
    let budgetMs = Infinity;
    if (evRate > 0) budgetMs = Math.min(budgetMs, (EVENT_BUDGET / evRate) * 1000);
    if (byteRate > 0) budgetMs = Math.min(budgetMs, (BYTE_BUDGET / byteRate) * 1000);
    if (!(budgetMs < this.fullTotal)) {
      if (this.adaptive) {
        this.adaptive = false;
        this.back = this.baseBack;
        this.ahead = this.baseAhead;
        this.slice = this.baseSlice;
        this.quickBack = QUICK_BACK;
        this.quickAhead = QUICK_AHEAD;
      }
      return;
    }
    const limit = Math.max(1, Math.floor(budgetMs));
    this.adaptive = true;
    this.back = Math.max(0, Math.round(limit / 6));
    this.ahead = Math.max(1, limit - this.back);
    this.slice = Math.max(1, Math.round(this.ahead / 4));
    // Dense scripts need the whole (budgeted) look-ahead on the first read: a tiny quick window would expire before the
    // next read returns and every frame would chase a fresh window.
    this.quickBack = Math.min(QUICK_BACK, Math.max(1, this.back));
    this.quickAhead = Math.max(1, this.ahead);
  }

  private apply(a: number, b: number, events: AssEvent[]): void {
    const start = this.diagnosticsEnabled ? performance.now() : 0;
    const coveredBefore = this.has && this.lastT >= this.lo && this.lastT < this.hi;
    this.updateBudget(a, b, events);
    const removed: number[] = [];
    const added: AssEvent[] = [];
    if (!(this.has && a <= this.hi && b >= this.lo)) {
      this.ev.forEach((_e, i) => removed.push(i));
      this.ev.clear();
      [this.lo, this.hi, this.has] = [a, b, true];
    } else [this.lo, this.hi] = [Math.min(this.lo, a), Math.max(this.hi, b)];
    const hasExisting = this.ev.size > 0;
    const fresh = new Set<number>();
    for (const e of events) {
      if (hasExisting && this.ev.has(e.index)) continue;
      const s = msOf(e.start);
      if (s >= b) continue;
      const end = msOf(e.end);
      if (end <= a || end <= s) continue;
      this.ev.set(e.index, e);
      added.push(e);
      fresh.add(e.index);
    }
    // A denser density estimate may shrink the kept range right away (around the playhead when it is inside).
    if (this.has && this.lastT >= this.lo && this.lastT < this.hi) {
      const cut = this.trim(this.lastT);
      for (const id of cut) if (!fresh.has(id)) removed.push(id);
    }
    this.quickShort = !(this.has && this.lastT >= this.lo && this.lastT < this.hi);
    const keptAdded = added.length ? added.filter((e) => this.ev.has(e.index)) : added;
    // Record merge/filter work before onChange can synchronously redraw.
    if (this.diagnosticsEnabled) this.applyTotalMs += performance.now() - start;
    this.hooks.onChange(keptAdded, removed, coveredBefore);
    // Chain the next read immediately when the buffer is already below the latency-aware lead (or the playhead passed the
    // window) instead of waiting for the next frame; coalescing worker reads are slow enough that waiting loses frames.
    if (!this.dead && this.reqs.length === 0 && this.has && performance.now() >= this.retryAt) {
      if (this.lastT >= this.hi) {
        const [a, b] = this.quickWindow(this.lastT);
        this.load(a, b);
      } else if (this.source.supportsCoalesce && this.hi - this.lastT < this.refillLead() && this.hi < msOf(this.source.duration) + 1) {
        this.load(this.hi, Math.min(this.lastT + this.ahead, this.hi + this.forwardSlice()));
      }
    }
  }

  /** Drops events outside [t - back, t + 1.5 * ahead] and shrinks the loaded range to match; returns removed indexes. */
  private trim(tMs: number): number[] {
    const from = tMs - this.back;
    const to = tMs + Math.round(this.ahead * 1.5);
    if (!this.has || (this.lo >= from && this.hi <= to)) return [];
    if (from >= this.hi || to <= this.lo) {
      const removed = [...this.ev.keys()];
      this.ev.clear();
      this.lo = 0;
      this.hi = 0;
      this.has = false;
      return removed;
    }
    const removed: number[] = [];
    for (const [i, e] of this.ev) if (msOf(e.end) <= from || msOf(e.start) >= to) { this.ev.delete(i); removed.push(i); }
    this.lo = Math.max(this.lo, from);
    this.hi = Math.min(this.hi, to);
    if (this.lo >= this.hi) {
      this.lo = 0;
      this.hi = 0;
      this.has = false;
    }
    return removed;
  }

  /** Drops events that ended before `t - back` (or start after `t + 1.5 * ahead`); the covered range shrinks to match. */
  private evict(tMs: number): void {
    const removed = this.trim(tMs);
    if (removed.length) this.hooks.onChange([], removed);
  }
}
