import { XparError, type XparErrorCode } from '../format/errors';
import { eventFromWire } from '../parser/EventParser';
import type { AssEvent } from '../types/script';
import { openSource, type SourceKind } from './open';
import type { FromWorker, ToWorker } from './protocol';
import type { ReadWindowOptions, SourceStats, SubtitleSource } from './types';

export interface WorkerSourceOptions {
  /** A Worker running `pulsar-ass-renderer/worker`, or a function that creates one (e.g. `() => new Worker(new URL(...), { type: 'module' })`). */
  worker?: Worker | (() => Worker) | null;
  kind?: SourceKind;
  onProgress?: (bytes: number, total: number) => void;
  signal?: AbortSignal;
}

const abortError = (): XparError => new XparError('ABORTED', 'opening was cancelled');
const closedError = (): XparError => new XparError('IO', 'source has been closed');
const isAbort = (e: unknown): boolean =>
  (e instanceof XparError && e.code === 'ABORTED') || (e instanceof Error && e.name === 'AbortError');
/** How many replacement workers may be created before a source gives up (bounded: a broken factory never loops). */
const MAX_RESTARTS = 2;
const ZERO_STATS: SourceStats = { bytesRead: 0, decodeMs: 0 };

/** Latest cumulative stats of one worker session; `indexMs` is kept once known (window replies may repeat or omit it). */
const sessionStats = (prev: SourceStats, next: SourceStats): SourceStats => {
  const indexMs = next.indexMs ?? prev.indexMs;
  return {
    bytesRead: next.bytesRead,
    decodeMs: next.decodeMs,
    ...(indexMs === undefined ? {} : { indexMs }),
  };
};

/** Totals of the whole source: dead sessions plus the current one. Indexing time (if any) also accumulates. */
const mergeStats = (base: SourceStats, cur: SourceStats): SourceStats => {
  const indexMs = cur.indexMs === undefined ? base.indexMs : (base.indexMs ?? 0) + cur.indexMs;
  return {
    bytesRead: base.bytesRead + cur.bytesRead,
    decodeMs: base.decodeMs + cur.decodeMs,
    ...(indexMs === undefined ? {} : { indexMs }),
  };
};

interface Pending {
  ok: (m: FromWorker) => void;
  err: (e: Error) => void;
}

interface Session {
  readonly worker: Worker;
  readonly owned: boolean;
  dead: boolean;
  stats: SourceStats;
  readonly waiting: Map<number, Pending>;
  readonly chunks: Map<number, AssEvent[]>;
  readonly mapped: Map<number, AssEvent[]>;
  detach: () => void;
}

interface Reopen {
  readonly promise: Promise<Session>;
  readonly controller: AbortController;
  waiters: number;
}

/**
 * Opens a Blob in a Worker: indexing, window reads and decoding all happen there, the main thread only receives ready
 * events. Without a usable Worker (none given, or it cannot be created) it falls back to `openSource` on this thread,
 * which still reads asynchronously in chunks. Closing the returned source terminates a Worker that was created from a factory.
 *
 * If the Worker fails (`error`, `messageerror`, `close`, a rejected `postMessage`, or termination) pending requests reject
 * at once and the session is marked dead. A factory Worker is started again on the next call (the blob is indexed
 * again there); a fixed Worker instance cannot be replaced and fails the call with an `XparError('IO')`.
 */
export const openSourceInWorker = async (blob: Blob, opts: WorkerSourceOptions = {}): Promise<SubtitleSource> => {
  const factory = typeof opts.worker === 'function';
  const startWorker = (): Worker | null => {
    try {
      if (typeof opts.worker === 'function') return opts.worker() ?? null;
      return (opts.worker as Worker | undefined) ?? null;
    } catch { return null; }
  };
  const initial = startWorker();
  if (!initial) return openSource(blob, { kind: opts.kind, onProgress: opts.onProgress, signal: opts.signal });
  const firstOwned = factory;
  let seq = 0;
  let closed = false;
  let unrecoverable: Error | null = null;
  let restarts = 0;
  let reopening: Reopen | null = null;
  let session: Session | null = null;
  /** Totals of sessions that died before the current one (the new worker counts its reads from zero). */
  let baseStats: SourceStats = { ...ZERO_STATS };
  let openedState: Extract<FromWorker, { op: 'opened' }>;

  const failure = (message: string): XparError => new XparError('IO', message);

  const drop = (s: Session, cause: Error, current: boolean): void => {
    if (s.dead) return;
    s.dead = true;
    if (current && session === s) {
      baseStats = mergeStats(baseStats, s.stats);
      session = null;
    }
    s.detach();
    if (s.owned) {
      try { s.worker.terminate(); } catch { /* already gone */ }
    }
    const pending = [...s.waiting.values()];
    s.waiting.clear();
    s.chunks.clear();
    s.mapped.clear();
    for (const p of pending) p.err(cause);
  };

  const post = (s: Session, m: ToWorker): boolean => {
    if (s.dead) return false;
    try {
      s.worker.postMessage(m);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      drop(s, failure(`source worker post failed: ${msg}`), true);
      return false;
    }
  };

  const askOn = <T extends FromWorker>(s: Session, m: ToWorker & { id: number }, signal?: AbortSignal): Promise<T> =>
    new Promise<T>((ok, err) => {
      if (signal?.aborted) { err(abortError()); return; }
      if (s.dead) { err(failure('source worker is not running')); return; }
      let settled = false;
      const onAbort = (): void => {
        if (!s.waiting.delete(m.id)) return;
        s.chunks.delete(m.id);
        s.mapped.delete(m.id);
        settled = true;
        finish();
        if (!s.dead) post(s, { op: 'cancel', id: m.id });
        err(abortError());
      };
      const finish = (): void => { signal?.removeEventListener('abort', onAbort); };
      s.waiting.set(m.id, {
        ok: (msg) => { if (settled) return; settled = true; finish(); ok(msg as T); },
        err: (e) => { if (settled) return; settled = true; finish(); err(e); },
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      if (!post(s, m) && s.waiting.delete(m.id)) {
        settled = true;
        finish();
        err(failure('source worker post failed'));
      }
    });

  const createSession = (worker: Worker, owned: boolean): Session => {
    const s: Session = {
      worker, owned, dead: false, stats: { ...ZERO_STATS }, waiting: new Map(), chunks: new Map(), mapped: new Map(), detach: () => undefined,
    };
    const target = worker as unknown as EventTarget;
    const onMessage = (e: Event): void => {
      if (s.dead) return;
      const raw = (e as MessageEvent<FromWorker>).data;
      if (!raw) return;
      if (raw.op === 'progress') { opts.onProgress?.(raw.bytes, raw.total); return; }
      if (raw.op === 'windowChunk') {
        if (!s.waiting.has(raw.id)) return;
        let parts = s.chunks.get(raw.id);
        if (!parts) s.chunks.set(raw.id, parts = []);
        // Decode each small chunk as it arrives instead of one huge map when the window completes.
        for (let i = 0; i < raw.events.length; i++) parts.push(eventFromWire(raw.events[i]));
        return;
      }
      if ((raw.op === 'window' || raw.op === 'opened') && raw.stats) s.stats = sessionStats(s.stats, raw.stats);
      const p = s.waiting.get(raw.id);
      if (!p) return;
      s.waiting.delete(raw.id);
      if (raw.op === 'error') { s.chunks.delete(raw.id); s.mapped.delete(raw.id); p.err(new XparError((raw.code as XparErrorCode) ?? 'IO', raw.message)); return; }
      if (raw.op === 'window') {
        const parts = s.chunks.get(raw.id);
        s.chunks.delete(raw.id);
        const list = parts ?? [];
        for (let i = 0; i < raw.events.length; i++) list.push(eventFromWire(raw.events[i]));
        s.mapped.set(raw.id, list);
      }
      p.ok(raw);
    };
    const onError = (e: Event): void => {
      const msg = (e as ErrorEvent).message || 'source worker failed';
      drop(s, failure(`source worker failed: ${msg}`), true);
    };
    const onMessageError = (): void => { drop(s, failure('source worker message could not be deserialized'), true); };
    const onClose = (): void => { drop(s, failure('source worker closed'), true); };
    if (typeof target.addEventListener === 'function') {
      target.addEventListener('message', onMessage);
      target.addEventListener('error', onError);
      target.addEventListener('messageerror', onMessageError);
      // Browsers do not dispatch `close` on a Worker instance, but test doubles and embedders may.
      target.addEventListener('close', onClose);
    }
    s.detach = (): void => {
      if (typeof target.removeEventListener !== 'function') return;
      target.removeEventListener('message', onMessage);
      target.removeEventListener('error', onError);
      target.removeEventListener('messageerror', onMessageError);
      target.removeEventListener('close', onClose);
    };
    return s;
  };

  session = createSession(initial, firstOwned);
  const firstSession = session;
  try {
    openedState = await askOn<Extract<FromWorker, { op: 'opened' }>>(firstSession, { op: 'open', id: ++seq, blob, kind: opts.kind }, opts.signal);
  } catch (e) {
    drop(firstSession, e instanceof Error ? e : failure(String(e)), true);
    throw e;
  }

  const runRestart = async (controller: AbortController): Promise<Session> => {
    if (closed) throw closedError();
    if (unrecoverable) throw unrecoverable;
    if (!factory) {
      unrecoverable = failure('source worker stopped and no worker factory is available to restart it');
      throw unrecoverable;
    }
    let attempts = restarts;
    let lastErr: Error = failure('source worker could not be restarted');
    while (attempts < MAX_RESTARTS) {
      if (closed) throw closedError();
      if (controller.signal.aborted) throw abortError();
      attempts++;
      const w = startWorker();
      if (!w) {
        restarts = attempts;
        lastErr = failure('source worker factory did not create a worker');
        continue;
      }
      const s = createSession(w, true);
      try {
        const opened = await askOn<Extract<FromWorker, { op: 'opened' }>>(s, { op: 'open', id: ++seq, blob, kind: opts.kind }, controller.signal);
        if (closed) throw closedError();
        if (controller.signal.aborted) throw abortError();
        session = s;
        openedState = opened;
        restarts = 0;
        return s;
      } catch (e) {
        const err = e instanceof Error ? e : failure(String(e));
        const cancelled = closed || controller.signal.aborted || isAbort(e);
        drop(s, closed ? closedError() : cancelled ? abortError() : err, false);
        if (cancelled) throw closed ? closedError() : abortError();
        restarts = attempts;
        lastErr = err;
      }
    }
    unrecoverable = lastErr;
    throw lastErr;
  };

  const ensureRestarted = (signal?: AbortSignal): Promise<Session> => {
    if (closed) return Promise.reject(closedError());
    if (signal?.aborted) return Promise.reject(abortError());
    if (unrecoverable) return Promise.reject(unrecoverable);
    if (!reopening) {
      const controller = new AbortController();
      const promise = runRestart(controller);
      const entry: Reopen = { promise, controller, waiters: 0 };
      reopening = entry;
      const clear = (): void => { if (reopening === entry) reopening = null; };
      promise.then(clear, clear);
    }
    const entry = reopening;
    entry.waiters++;
    return new Promise<Session>((resolve, reject) => {
      let done = false;
      const onAbort = (): void => {
        if (!finish()) return;
        if (entry.waiters === 0) {
          if (reopening === entry) reopening = null;
          entry.controller.abort();
        }
        reject(abortError());
      };
      const finish = (): boolean => {
        if (done) return false;
        done = true;
        entry.waiters--;
        signal?.removeEventListener('abort', onAbort);
        return true;
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      entry.promise.then(
        (s) => { if (finish()) resolve(s); },
        (e) => { if (finish()) reject(e); },
      );
    });
  };

  const ensureSession = async (signal?: AbortSignal): Promise<Session> => {
    if (closed) throw closedError();
    if (signal?.aborted) throw abortError();
    if (unrecoverable) throw unrecoverable;
    const live = session;
    if (live && !live.dead) return live;
    const s = await ensureRestarted(signal);
    if (closed) throw closedError();
    if (signal?.aborted) throw abortError();
    return s;
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    const entry = reopening;
    reopening = null;
    if (entry) entry.controller.abort();
    const s = session;
    if (!s) return;
    if (!s.dead && typeof s.worker.postMessage === 'function') {
      try { s.worker.postMessage({ op: 'close' }); } catch { /* already gone */ }
    }
    drop(s, closedError(), true);
  };

  const readWindow = async (t0: number, t1: number, signal?: AbortSignal, opts?: ReadWindowOptions): Promise<AssEvent[]> => {
    const s = await ensureSession(signal);
    const m = await askOn<Extract<FromWorker, { op: 'window' }>>(s, { op: 'read', id: ++seq, t0, t1, ...(opts?.minStartMs !== undefined ? { minStartMs: opts.minStartMs } : {}), ...(opts?.coalesce ? { coalesce: true } : {}) }, signal);
    const mapped = s.mapped.get(m.id);
    if (mapped) { s.mapped.delete(m.id); return mapped; }
    return m.events.map(eventFromWire);
  };

  const fontSection = async (signal?: AbortSignal): Promise<string | null> => {
    const s = await ensureSession(signal);
    const m = await askOn<Extract<FromWorker, { op: 'fonts' }>>(s, { op: 'fonts', id: ++seq }, signal);
    return m.text;
  };

  return {
    supportsCoalesce: true,
    get kind() { return openedState.kind; },
    get script() { return openedState.script; },
    get duration() { return openedState.duration; },
    get eventCount() { return openedState.eventCount; },
    readWindow,
    prefetch: (t0, t1) => {
      if (closed) return;
      const s = session;
      if (s && !s.dead) post(s, { op: 'warm', t0, t1 });
    },
    fontSection,
    stats: () => mergeStats(baseStats, session ? session.stats : ZERO_STATS),
    close,
  };
};
