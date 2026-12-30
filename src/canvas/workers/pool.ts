import type { Sprite } from '../raster';
import type { SpriteSpec } from '../types';

import { FaceBook, type FaceInfo } from './faces';
import { maskOf } from '../tint';
import type { FaceData, FromSprite, Job, ToSprite } from './protocol';

export type { FaceInfo } from './faces';

/** Jobs one worker may hold at once: enough to keep it fed, few enough that urgent work stays near the front. */
const PER_WORKER = 16;
const BATCH = 8;
/** A worker that holds jobs and has not answered for this long (ms of observed page time) is dead. */
const STALL_MS = 8000;
/** Face bytes per worker. */
const FACE_BUDGET = 64 << 20;

export interface PoolHooks {
  /** A sprite arrived. Only real sprites: whatever a worker could not build is left to the main thread. */
  built(key: string, s: Sprite): void;
  /** A worker message delivered several sprites; order matches the message. */
  builtBatch?(items: Array<{ key: string; sprite: Sprite }>): void;
  /** A worker could not build it (a face it does not carry, an exception, nothing came out): the owner builds it on the page thread. */
  refused(key: string): void;
  /** Room for more jobs (a message was processed). */
  free(): void;
  /** The pool is unusable (worker error, unsupported, stalled): the owner falls back to the main thread. */
  failed(reason: string): void;
}

interface Slot { w: Worker; load: number; stale: number; sent: Set<string>; ready: boolean; blur: boolean; waited: number }
interface Out { key: string; spec: SpriteSpec; gen: number }
interface Staged extends Job { key: string; gen: number }

/**
 * Builds sprites in Workers (OffscreenCanvas) and gets them back as ImageBitmaps. The main thread decides what to build and in which
 * order (the warm plan); the pool keeps its workers fed with a few jobs each and returns results through `hooks.built`. Anything it
 * cannot do identically (a font it does not carry, blur the worker cannot draw, a build that failed there) is refused or handed back
 * unbuilt: the main-thread path stays complete on its own and is the only judge of "this sprite cannot be built".
 */
export class SpritePool {
  private readonly slots: Slot[] = [];
  private readonly out = new Map<number, Out>();
  private readonly inflight = new Map<string, number>();
  private readonly refused = new Set<string>();
  private readonly affinity = new Map<string, number>();
  private readonly staged: Staged[] = [];
  /** Job of a key (this generation) and staged jobs by id: a frame that waits for hundreds of sprites finds each at once. */
  private readonly idOf = new Map<string, number>();
  private readonly stagedById = new Map<number, Staged>();
  private readonly book: FaceBook;
  private seq = 0;
  private gen = 0;
  private tick = 0;
  dead = false;
  /** Sprites received from workers, for the metrics. */
  received = 0;

  constructor(factory: () => Worker, size: number, private readonly hooks: PoolHooks, faceBudget = FACE_BUDGET) {
    this.book = new FaceBook(faceBudget);
    try {
      for (let i = 0; i < size; i++) this.slots.push(this.open(factory()));
    } catch (e) { this.fail(e instanceof Error ? e.message : String(e)); }
  }

  get size(): number { return this.slots.length; }
  get ready(): boolean { return !this.dead && this.slots.some((s) => s.ready); }
  /** Workers are starting (not ready yet, not failed). */
  get booting(): boolean { return !this.dead && !this.ready; }
  get pending(): number { return this.inflight.size; }
  /** True while this key was handed to the pool and has not come back. */
  has(key: string): boolean { return this.inflight.has(key); }

  private open(w: Worker): Slot {
    const slot: Slot = { w, load: 0, stale: 0, sent: new Set(), ready: false, blur: false, waited: 0 };
    w.addEventListener('message', (e: MessageEvent<FromSprite>) => this.onMessage(slot, e.data));
    w.addEventListener('error', (e) => this.fail(e.message || 'sprite worker error'));
    w.addEventListener('messageerror', () => this.fail('sprite worker message could not be read'));
    w.postMessage({ op: 'init' } satisfies ToSprite);
    return slot;
  }

  private onMessage(slot: Slot, m: FromSprite): void {
    if (this.dead) { if (m.op === 'built') m.items.forEach((i) => i.bitmap?.close()); return; }
    slot.waited = 0;
    if (m.op === 'ready') {
      if (!m.ok) { this.fail('OffscreenCanvas text is not supported in a worker'); return; }
      [slot.ready, slot.blur] = [true, m.blur];
      this.syncFaces(slot);
      this.hooks.free();
    } else if (m.op === 'faces') this.book.failed(m.failed);
    else if (m.op === 'dropped') {
      slot.stale = Math.max(0, slot.stale - m.n);
      this.hooks.free();
    } else this.onBuilt(slot, m);
  }

  private onBuilt(slot: Slot, m: Extract<FromSprite, { op: 'built' }>): void {
    const stale = m.gen !== this.gen;
    if (stale) slot.stale = Math.max(0, slot.stale - m.items.length);
    else slot.load = Math.max(0, slot.load - m.items.length);
    const built: Array<{ key: string; sprite: Sprite }> = [];
    let individual = false;
    for (const it of m.items) {
      const o = this.out.get(it.id);
      this.out.delete(it.id);
      if (o && this.idOf.get(o.key) === it.id) this.idOf.delete(o.key);
      // Stale (fonts changed or a seek: `invalidate`), or the family has failed in the worker since the job was sent: never cache these pixels.
      if (!o || m.gen !== this.gen) { it.bitmap?.close(); continue; }
      this.inflight.delete(o.key);
      if (!this.book.allows(o.spec)) { it.bitmap?.close(); individual = true; this.refuse(o.key); continue; }
      if (!it.bitmap) { individual = true; this.refuse(o.key); continue; }
      this.received++;
      const mask = maskOf(o.spec);
      if (mask) this.affinity.set(mask.key, this.slots.indexOf(slot));
      built.push({ key: o.key, sprite: { canvas: it.bitmap, w: it.w, h: it.h, boxW: it.boxW, ox: it.ox, oy: it.oy, bytes: it.bytes } });
    }
    if (this.hooks.builtBatch && built.length && !individual) this.hooks.builtBatch(built);
    else built.forEach(({ key, sprite }) => this.hooks.built(key, sprite));
    this.hooks.free();
  }

  private refuse(key: string): void {
    this.refused.add(key);
    this.hooks.refused(key);
  }

  /** The faces the page has loaded (fonts changed): workers drop the old set and get the families the next sprites need. */
  setFaces(faces: FaceInfo[]): void {
    this.blobs.clear();
    this.book.set(faces);
    this.slots.forEach((s) => { if (s.ready) this.syncFaces(s); });
  }

  private syncFaces(s: Slot): void {
    const want = this.book.wanted();
    const add: FaceData[] = [];
    for (const [k, f] of want) if (!s.sent.has(k)) { add.push({ key: k, family: f.family, weight: f.weight, italic: f.italic, data: this.blobOf(f), overrides: f.overrides }); s.sent.add(k); }
    const remove = [...s.sent].filter((k) => !want.has(k));
    remove.forEach((k) => s.sent.delete(k));
    if (add.length || remove.length) this.post(s, { op: 'fonts', add, remove });
  }

  /**
   * One Blob per face for every worker. A copy of the font bytes per worker on the page thread (`slice` plus a transfer) was the top
   * cost of the first frames of playback with 8 workers: 170 ms of a 1.5 s start of the Yomi no Tsugai 15 opening on an RTX 4060 laptop.
   */
  private readonly blobs = new Map<Uint8Array, Blob>();
  private blobOf(f: FaceInfo): Blob {
    let b = this.blobs.get(f.data);
    if (!b) this.blobs.set(f.data, (b = new Blob([f.data as BlobPart])));
    return b;
  }

  private post(s: Slot, m: ToSprite, transfer: Transferable[] = []): void {
    try { s.w.postMessage(m, transfer); } catch (e) { this.fail(e instanceof Error ? e.message : String(e)); }
  }

  /** Blurs need a worker that blurs for real; every family the page holds must be registered there. Registers the families the sprite needs. */
  accepts(spec: SpriteSpec, key: string): boolean {
    if (this.dead || this.refused.has(key)) return false;
    if (spec.plates.some((p) => p.blur > 0) && !this.slots.every((s) => !s.ready || s.blur)) return false;
    const r = this.book.take(spec);
    if (r.grew) this.slots.forEach((s) => { if (s.ready) this.syncFaces(s); });
    return r.ok;
  }

  /** Room for more jobs right now (stale jobs a worker still holds count: it cannot drop them). */
  get capacity(): number {
    return this.dead ? 0 : this.slots.reduce((n, s) => n + (s.ready ? PER_WORKER - s.load : 0), 0) - this.staged.length;
  }

  /** Promote a queued or worker-mailbox job when the current frame is waiting for it. */
  prioritize(key: string, prio = -1): void {
    const id = this.idOf.get(key);
    const out = id === undefined ? undefined : this.out.get(id);
    if (id === undefined || !out || out.key !== key || out.gen !== this.gen) return;
    const staged = this.stagedById.get(id);
    if (staged) staged.prio = Math.min(staged.prio, prio);
    else for (const s of this.slots) if (s.load > 0) this.post(s, { op: 'reprioritize', id, prio }, []);
  }

  /** Queues a job; `flush()` sends what is queued. False when full. A key already on its way counts as taken. `prio`: lowest is built first (the time the sprite is first drawn; -1 for one a frame waits for). */
  submit(key: string, spec: SpriteSpec, prio = 0): boolean {
    if (this.inflight.has(key)) return true;
    if (prio >= 0 && this.capacity <= 0) return false;
    const id = ++this.seq;
    this.out.set(id, { key, spec, gen: this.gen });
    this.idOf.set(key, id);
    this.inflight.set(key, performance.now());
    const job = { id, spec, prio, key, gen: this.gen };
    this.staged.push(job);
    this.stagedById.set(id, job);
    return true;
  }

  /** Sends the queued jobs to the least loaded workers in batches. A white mask is built once per worker that draws with it, so jobs of one shape
   * travel together: the mask's affinity is claimed when its first job is SENT (not when it lands, late for the rest of the burst), and a batch
   * stops at the first job whose mask lives on another worker instead of handing it a shape it would rasterise from scratch. */
  flush(): void {
    this.watch();
    const ready = this.slots.filter((s) => s.ready && s.load < PER_WORKER);
    if (this.staged.length > 1) this.staged.sort((a, b) => a.prio - b.prio);
    while (this.staged.length && ready.length && !this.dead) {
      const first = this.staged[0]!;
      const fk = this.maskKey(first.spec);
      const pref = fk === undefined ? undefined : this.affinity.get(fk);
      const own = pref === undefined ? ready : ready.filter((s) => this.slots.indexOf(s) === pref);
      const pool = own.length ? own : ready; // the mask worker is full or gone: any worker may build a second copy and takes the affinity
      const s = pool.reduce((a, b) => (b.load < a.load ? b : a));
      const idx = this.slots.indexOf(s);
      if (fk !== undefined) this.affinity.set(fk, idx);
      const cap = Math.min(BATCH, PER_WORKER - s.load);
      let n = 1;
      while (n < this.staged.length && n < cap) {
        const jk = this.maskKey(this.staged[n]!.spec);
        if (jk === undefined) { n++; continue; } // no shared mask: fits any worker
        if (!this.affinity.has(jk)) this.affinity.set(jk, idx);
        else if (this.affinity.get(jk) !== idx) break; // its mask lives elsewhere: send it there, not to this mailbox
        n++;
      }
      const batch = this.staged.splice(0, n);
      for (const j of batch) this.stagedById.delete(j.id);
      s.load += batch.length;
      const gen = batch[0].gen;
      this.post(s, { op: 'build', gen, jobs: batch.map(({ id, spec, prio }) => ({ id, spec, prio })) }, []);
      if (s.load >= PER_WORKER) ready.splice(ready.indexOf(s), 1);
    }
  }

  /** The white-mask key a spec draws from (shared by every colour of the shape), or undefined when it has none. */
  private maskKey(spec: SpriteSpec): string | undefined { return maskOf(spec)?.key; }

  /** Dead-worker watch: time is counted only while the page is running frames (a frozen tab must not look like a hung worker). */
  private watch(): void {
    const now = performance.now();
    const dt = this.tick && now - this.tick < 1000 ? now - this.tick : 0;
    this.tick = now;
    for (const s of this.slots) if (s.load > 0 && (s.waited += dt) > STALL_MS) { this.fail('sprite worker stopped answering'); return; }
  }

  /** Results of jobs sent before this call are dropped (fonts changed, or a seek moved the plan elsewhere). Their logical capacity is released immediately; the worker still accounts for the stale mailbox until it reports the drop. */
  invalidate(): void {
    this.gen++;
    this.affinity.clear();
    this.staged.length = 0;
    this.stagedById.clear();
    this.out.clear();
    this.idOf.clear();
    this.inflight.clear();
    for (const s of this.slots) {
      if (s.load > 0) {
        s.stale += s.load;
        s.load = 0;
        this.post(s, { op: 'drop', gen: this.gen });
      }
    }
    this.hooks.free();
  }

  private fail(reason: string): void {
    if (this.dead) return;
    this.destroy();
    this.hooks.failed(reason);
  }

  destroy(): void {
    this.dead = true;
    this.affinity.clear();
    this.slots.forEach((s) => s.w.terminate());
    this.slots.length = 0;
    this.staged.length = 0;
    this.stagedById.clear();
    this.inflight.clear();
    this.out.clear();
    this.idOf.clear();
  }
}
