import { MinHeap } from './heap';

/** What the plan needs of the sprite cache: pinning. */
export interface Pins {
  pin(key: string): boolean;
  unpin(key: string): void;
  /** When the cache can tell stores and evictions, `check` looks only at the wanted sprites that are missing. */
  watch?: { stored(key: string): void; dropped(key: string): void; cleared(): void } | null;
}

/** What the plan wants of a sprite: held through `until` (last frame that may draw it), first drawn at `ms`. */
interface Want { until: number; ms: number }

/**
 * The promise side of the warm plan: a sprite wanted by an event that has not ended yet is kept resident until the last frame that may
 * draw it (`until`) has passed, whatever else is built meanwhile. A sprite that is not cached yet is pinned when it arrives (`wants`).
 * `check` answers the other half of the promise: which wanted sprites are NOT actually in the cache right now.
 */
export class Ahead {
  private readonly wanted = new Map<string, Want>();
  private readonly order = new MinHeap<{ ms: number; key: string }>((e) => e.ms);
  /**
   * Wanted keys the cache may not hold: added when a hold finds the sprite absent or the cache evicts a wanted one, removed when it
   * is stored. A dense ending wants thousands of sprites; scanning all of them every frame cost more than drawing them.
   * Null when the cache cannot report (then `check` scans every wanted key).
   */
  private readonly missing: Set<string> | null;
  /** The missing keys by first-draw time (lazy: an entry whose key was stored, released or re-timed is dropped when it reaches the top). */
  private readonly due = new MinHeap<{ ms: number; key: string }>((e) => e.ms);

  constructor(private readonly cache: Pins) {
    if (!('watch' in cache)) { this.missing = null; return; }
    this.missing = new Set<string>();
    cache.watch = {
      stored: (k) => { this.missing!.delete(k); },
      dropped: (k) => { if (this.wanted.has(k)) this.miss(k); },
      cleared: () => { for (const k of this.wanted.keys()) this.miss(k); },
    };
  }

  get size(): number { return this.wanted.size; }

  private miss(key: string): void {
    const w = this.wanted.get(key);
    if (!this.missing || !w) return;
    this.missing.add(key);
    this.due.push({ ms: w.ms, key });
  }

  /** The plan wants `key` up to `until` (ms), first drawn at `ms`: pins it now when it is cached, else when it lands. */
  hold(key: string, until: number, ms?: number): void {
    const had = this.wanted.get(key);
    if (had) {
      if (ms !== undefined && ms < had.ms) { had.ms = ms; if (this.missing?.has(key)) this.due.push({ ms, key }); }
      if (had.until >= until) return;
      had.until = until;
    } else this.wanted.set(key, { until, ms: ms ?? until });
    this.order.push({ ms: until, key });
    if (!this.cache.pin(key)) this.miss(key);
  }

  wants(key: string): boolean { return this.wanted.has(key); }

  /** Pinned until `ms`, or undefined. */
  untilOf(key: string): number | undefined { return this.wanted.get(key)?.until; }

  /** Frames before `t` are over: sprites nobody will draw any more go back to the LRU. */
  release(t: number): void {
    for (let e = this.order.peek(); e && e.ms <= t; e = this.order.peek()) {
      this.order.pop();
      if (this.wanted.get(e.key)?.until === e.ms) { this.wanted.delete(e.key); this.missing?.delete(e.key); this.cache.unpin(e.key); }
    }
  }

  /** The earliest first-draw time of a sprite the plan promised to a frame but the cache does not hold (Infinity: the promise is real). */
  check(cached: (key: string) => boolean): number {
    let out = Infinity;
    if (!this.missing) {
      for (const [k, w] of this.wanted) if (w.ms < out && !cached(k)) out = w.ms;
      return out;
    }
    // The earliest missing one only: a dense opening has thousands wanted ahead, and scanning them every frame cost more than drawing.
    for (let e = this.due.peek(); e; e = this.due.peek()) {
      const w = this.wanted.get(e.key);
      if (!w || w.ms !== e.ms || !this.missing.has(e.key)) { this.due.pop(); continue; }
      if (cached(e.key)) { this.missing.delete(e.key); this.due.pop(); continue; }
      return e.ms;
    }
    return out;
  }

  clear(): void {
    for (const k of this.wanted.keys()) this.cache.unpin(k);
    this.wanted.clear();
    this.missing?.clear();
    this.due.clear();
    this.order.clear();
  }
}
