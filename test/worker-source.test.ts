// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { parseScript } from '../src/parser/ScriptParser';
import { attachSourceHost, inWindow, openSourceInWorker, type HostScope, type SourceStats, type SubtitleSource } from '../src/source';
import type { FromWorker, ToWorker } from '../src/source/protocol';
import type { AssEvent } from '../src/types/script';

const HEAD = '[Script Info]\nPlayResX: 640\nPlayResY: 360\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
const TEXT = `${HEAD}Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,One\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Two\nDialogue: 0,0:00:05.00,0:00:06.00,Default,,0,0,0,,Three\n`;
const parsed = parseScript(TEXT);
const reference = (t0: number, t1: number): AssEvent[] =>
  parsed.events.filter((e) => inWindow(e, t0, t1)).sort((a, b) => a.index - b.index);
const blob = (): Blob => new Blob([TEXT]);
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const asWorker = (w: MockWorker): Worker => w as unknown as Worker;

type Listener = (e: unknown) => void;

interface MockWorker {
  readonly sent: ToWorker[];
  readonly terminations: number;
  readonly terminated: boolean;
  postMessage(m: ToWorker): void;
  addEventListener(type: string, fn: Listener): void;
  removeEventListener(type: string, fn: Listener): void;
  terminate(): void;
  fire(type: string, event?: unknown): void;
  reply(message: FromWorker): void;
}

const makeWorker = (
  onPost?: (m: ToWorker, w: MockWorker) => void,
  opts: { throwOnPost?: (m: ToWorker) => boolean } = {},
): MockWorker => {
  const listeners = new Map<string, Set<Listener>>();
  const sent: ToWorker[] = [];
  let terminations = 0;
  let dead = false;
  const api: MockWorker = {
    sent,
    get terminations() { return terminations; },
    get terminated() { return dead; },
    postMessage(m) {
      sent.push(m);
      if (dead) return;
      if (opts.throwOnPost?.(m)) throw new Error('post refused');
      onPost?.(m, api);
    },
    addEventListener(type, fn) {
      const set = listeners.get(type) ?? new Set<Listener>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    terminate() { terminations++; dead = true; },
    fire(type, event = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
    },
    reply(message) {
      api.fire('message', { data: structuredClone(message) });
    },
  };
  return api;
};

/** A Worker double running the real source host, dispatching asynchronously like a real Worker. */
const hostWorker = (): MockWorker => {
  let hostFn: ((e: { data: ToWorker }) => void) | null = null;
  let api!: MockWorker;
  const scope: HostScope = {
    postMessage: (m: FromWorker) => { queueMicrotask(() => { if (!api.terminated) api.reply(m); }); },
    addEventListener: (_type, fn) => { hostFn = fn; },
  };
  attachSourceHost(scope);
  api = makeWorker((m) => {
    queueMicrotask(() => { if (!api.terminated && hostFn) hostFn({ data: m }); });
  });
  return api;
};

interface ScriptWorkerOptions {
  holdOpen?: boolean;
  holdRead?: number;
  openStats?: SourceStats;
  windowStats?: (t0: number, t1: number) => SourceStats;
  openError?: { message: string; code?: string };
  fontText?: string | null;
  throwOnPost?: (m: ToWorker) => boolean;
}

interface ScriptedWorker extends MockWorker {
  releaseOpen(): void;
  releaseRead(): void;
}

/** A Worker double answering the source protocol from the test's parsed script; open/read replies can be held. */
const scriptedWorker = (opts: ScriptWorkerOptions = {}): ScriptedWorker => {
  const duration = parsed.events.reduce((m, e) => Math.max(m, e.end), 0);
  const openStats: SourceStats = opts.openStats ?? { bytesRead: 0, decodeMs: 0, indexMs: 1 };
  let heldOpen: (() => void) | null = null;
  const heldReads: Array<() => void> = [];
  let heldReadCount = opts.holdRead ?? 0;
  let api!: ScriptedWorker;
  const base = makeWorker((m) => {
    if (m.op === 'open') {
      const reply = (): void => {
        if (opts.openError) {
          api.reply({
            op: 'error', id: m.id, message: opts.openError.message,
            ...(opts.openError.code === undefined ? {} : { code: opts.openError.code }),
          });
        } else {
          api.reply({
            op: 'opened', id: m.id, kind: 'ass-file',
            script: { info: parsed.info, styles: parsed.styles, warnings: [] },
            duration, eventCount: parsed.events.length, stats: openStats,
          });
        }
      };
      if (opts.holdOpen) heldOpen = reply;
      else reply();
    } else if (m.op === 'read') {
      const reply = (): void => {
        api.reply({
          op: 'window', id: m.id,
          events: reference(m.t0, m.t1),
          stats: (opts.windowStats ?? ((): SourceStats => openStats))(m.t0, m.t1),
        });
      };
      if (heldReadCount > 0) {
        heldReadCount--;
        heldReads.push(reply);
      } else reply();
    } else if (m.op === 'fonts') {
      api.reply({ op: 'fonts', id: m.id, text: opts.fontText ?? null });
    }
  }, { ...(opts.throwOnPost ? { throwOnPost: opts.throwOnPost } : {}) });
  api = Object.assign(base, {
    releaseOpen: (): void => { const fn = heldOpen; heldOpen = null; fn?.(); },
    releaseRead: (): void => { const fn = heldReads.shift(); fn?.(); },
  });
  return api;
};

describe('worker source: failures and restarts', () => {
  it.each([
    ['error', { message: 'startup failed' }, /startup failed/],
    ['close', {}, /closed/],
  ] as const)('open rejects on worker %s and terminates an owned worker', async (type, event, message) => {
    const workers: MockWorker[] = [];
    const factory = (): Worker => {
      const w = makeWorker();
      workers.push(w);
      return asWorker(w);
    };
    const pending = openSourceInWorker(blob(), { worker: factory });
    expect(workers).toHaveLength(1);
    expect(workers[0]!.sent.map((m) => m.op)).toEqual(['open']);
    workers[0]!.fire(type, event);
    await expect(pending).rejects.toMatchObject({ code: 'IO', message: expect.stringMatching(message) });
    expect(workers[0]!.terminated).toBe(true);
    expect(workers[0]!.terminations).toBe(1);
  });

  it('open failure on a fixed worker rejects without terminating it', async () => {
    const worker = makeWorker();
    const pending = openSourceInWorker(blob(), { worker: asWorker(worker) });
    worker.fire('error', { message: 'startup failed' });
    await expect(pending).rejects.toMatchObject({ code: 'IO', message: expect.stringMatching(/startup failed/) });
    expect(worker.terminated).toBe(false);
    expect(worker.terminations).toBe(0);
  });

  it.each([
    ['error', { message: 'read broke' }, /read broke/],
    ['close', {}, /closed/],
    ['messageerror', {}, /deserialized/],
  ] as const)('pending read rejects on worker %s, then the next read restarts', async (type, event, message) => {
    const workers: ScriptedWorker[] = [];
    const factory = (): Worker => {
      const w = workers.length === 0 ? scriptedWorker({ holdRead: 1 }) : scriptedWorker();
      workers.push(w);
      return asWorker(w);
    };
    const source = await openSourceInWorker(blob(), { worker: factory });
    const pending = source.readWindow(0, 1.5);
    await tick();
    expect(workers[0]!.sent.some((m) => m.op === 'read')).toBe(true);
    workers[0]!.fire(type, event);
    await expect(pending).rejects.toMatchObject({ code: 'IO', message: expect.stringMatching(message) });
    expect(workers[0]!.terminated).toBe(true);
    expect(workers[0]!.terminations).toBe(1);

    expect(await source.readWindow(0, 1.5)).toEqual(reference(0, 1.5));
    expect(workers).toHaveLength(2);
    expect(workers[1]!.sent.filter((m) => m.op === 'open')).toHaveLength(1);
    expect(workers[1]!.sent.filter((m) => m.op === 'read')).toHaveLength(1);
    source.close?.();
  });

  it('restarts a real host worker after a fatal error and reads the same windows', async () => {
    const workers: MockWorker[] = [];
    const factory = (): Worker => {
      const w = hostWorker();
      workers.push(w);
      return asWorker(w);
    };
    const source = await openSourceInWorker(blob(), { worker: factory });
    expect(await source.readWindow(0, 1.5)).toEqual(reference(0, 1.5));
    workers[0]!.fire('error', { message: 'boom' });
    await tick();
    expect(workers[0]!.terminated).toBe(true);
    expect(await source.readWindow(0, 1.5)).toEqual(reference(0, 1.5));
    expect(workers).toHaveLength(2);
    source.close?.();
  });

  it('a rejected postMessage rejects the open and terminates the worker', async () => {
    const workers: MockWorker[] = [];
    const factory = (): Worker => {
      const w = makeWorker(undefined, { throwOnPost: (m) => m.op === 'open' });
      workers.push(w);
      return asWorker(w);
    };
    await expect(openSourceInWorker(blob(), { worker: factory })).rejects.toMatchObject({
      code: 'IO', message: expect.stringMatching(/post failed/),
    });
    expect(workers[0]!.terminated).toBe(true);
    expect(workers[0]!.terminations).toBe(1);
  });

  it('a rejected postMessage during a read rejects it and the next read restarts', async () => {
    const workers: ScriptedWorker[] = [];
    const factory = (): Worker => {
      const w = workers.length === 0 ? scriptedWorker({ throwOnPost: (m) => m.op === 'read' }) : scriptedWorker();
      workers.push(w);
      return asWorker(w);
    };
    const source = await openSourceInWorker(blob(), { worker: factory });
    await expect(source.readWindow(0, 1.5)).rejects.toMatchObject({
      code: 'IO', message: expect.stringMatching(/post failed/),
    });
    expect(workers[0]!.terminated).toBe(true);
    expect(workers[0]!.terminations).toBe(1);
    expect(await source.readWindow(0, 1.5)).toEqual(reference(0, 1.5));
    expect(workers).toHaveLength(2);
  });

  it('gives up after MAX_RESTARTS and stays unrecoverable without creating more workers', async () => {
    let calls = 0;
    const workers: ScriptedWorker[] = [];
    const factory = (): Worker => {
      calls++;
      if (calls === 1) {
        const w = scriptedWorker();
        workers.push(w);
        return asWorker(w);
      }
      return null as unknown as Worker;
    };
    const source = await openSourceInWorker(blob(), { worker: factory });
    workers[0]!.fire('error', { message: 'gone' });
    await expect(source.readWindow(0, 1.5)).rejects.toMatchObject({
      code: 'IO', message: expect.stringMatching(/factory|restart/),
    });
    expect(calls).toBe(3);
    await expect(source.readWindow(0, 1.5)).rejects.toMatchObject({ code: 'IO' });
    expect(calls).toBe(3);
  });

  it('propagates the last worker error code and keeps it after giving up', async () => {
    let calls = 0;
    const workers: ScriptedWorker[] = [];
    const factory = (): Worker => {
      calls++;
      const w = scriptedWorker(calls === 1 ? {} : { openError: { message: 'not supported here', code: 'UNSUPPORTED' } });
      workers.push(w);
      return asWorker(w);
    };
    const source = await openSourceInWorker(blob(), { worker: factory });
    workers[0]!.fire('error', { message: 'gone' });
    await expect(source.readWindow(0, 1.5)).rejects.toMatchObject({
      code: 'UNSUPPORTED', message: expect.stringMatching(/not supported here/),
    });
    expect(calls).toBe(3);
    expect(workers).toHaveLength(3);
    expect(workers[1]!.terminated).toBe(true);
    expect(workers[2]!.terminated).toBe(true);
    await expect(source.readWindow(0, 1.5)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(calls).toBe(3);
  });

  it('a fixed worker instance that dies fails with IO without restart or termination', async () => {
    const worker = scriptedWorker({ holdRead: 1 });
    const source = await openSourceInWorker(blob(), { worker: asWorker(worker) });
    const pending = source.readWindow(0, 1.5);
    await tick();
    worker.fire('error', { message: 'fixed died' });
    await expect(pending).rejects.toMatchObject({ code: 'IO', message: expect.stringMatching(/fixed died/) });
    expect(worker.terminated).toBe(false);
    await expect(source.readWindow(0, 1.5)).rejects.toMatchObject({
      code: 'IO', message: expect.stringMatching(/no worker factory|restart/),
    });
    await expect(source.readWindow(0, 1.5)).rejects.toMatchObject({ code: 'IO' });
    expect(worker.terminations).toBe(0);
    expect(worker.sent.filter((m) => m.op === 'open')).toHaveLength(1);
    expect(worker.sent.filter((m) => m.op === 'read')).toHaveLength(1);
  });

  it('accumulates stats across restarts without double counting and keeps indexMs', async () => {
    const workers: ScriptedWorker[] = [];
    const factory = (): Worker => {
      const w = workers.length === 0
        ? scriptedWorker({
          openStats: { bytesRead: 0, decodeMs: 0, indexMs: 5 },
          windowStats: () => ({ bytesRead: 100, decodeMs: 10, indexMs: 5 }),
        })
        : scriptedWorker({
          openStats: { bytesRead: 5, decodeMs: 1, indexMs: 3 },
          windowStats: () => ({ bytesRead: 20, decodeMs: 4 }),
        });
      workers.push(w);
      return asWorker(w);
    };
    const source = await openSourceInWorker(blob(), { worker: factory });
    expect(source.stats!()).toEqual({ bytesRead: 0, decodeMs: 0, indexMs: 5 });
    await source.readWindow(0, 1.5);
    expect(source.stats!()).toEqual({ bytesRead: 100, decodeMs: 10, indexMs: 5 });

    workers[0]!.fire('error', { message: 'gone' });
    expect(source.stats!()).toEqual({ bytesRead: 100, decodeMs: 10, indexMs: 5 });

    await source.readWindow(0, 1.5);
    expect(source.stats!()).toEqual({ bytesRead: 120, decodeMs: 14, indexMs: 8 });
    expect(workers).toHaveLength(2);
  });
});

describe('worker source: restart sharing, abort and close', () => {
  it('two concurrent reads share a single restart worker', async () => {
    const workers: ScriptedWorker[] = [];
    const factory = (): Worker => {
      const w = workers.length === 0 ? scriptedWorker() : scriptedWorker({ holdOpen: true });
      workers.push(w);
      return asWorker(w);
    };
    const source = await openSourceInWorker(blob(), { worker: factory });
    workers[0]!.fire('error', { message: 'gone' });
    const a = source.readWindow(0, 1.5);
    const b = source.readWindow(1.5, 4);
    await tick();
    expect(workers).toHaveLength(2);
    expect(workers[1]!.sent.filter((m) => m.op === 'open')).toHaveLength(1);

    workers[1]!.releaseOpen();
    expect(await a).toEqual(reference(0, 1.5));
    expect(await b).toEqual(reference(1.5, 4));
    expect(workers).toHaveLength(2);
    expect(workers[1]!.sent.filter((m) => m.op === 'open')).toHaveLength(1);
    expect(workers[1]!.sent.filter((m) => m.op === 'read')).toHaveLength(2);
    source.close?.();
  });

  it('aborting a read during restart rejects promptly, cleans up the new worker and allows later reads', async () => {
    const workers: ScriptedWorker[] = [];
    const factory = (): Worker => {
      const w = workers.length === 0
        ? scriptedWorker()
        : workers.length === 1
          ? scriptedWorker({ holdOpen: true })
          : scriptedWorker();
      workers.push(w);
      return asWorker(w);
    };
    const source = await openSourceInWorker(blob(), { worker: factory });
    workers[0]!.fire('error', { message: 'gone' });
    const ac = new AbortController();
    const pending = source.readWindow(0, 1.5, ac.signal);
    await tick();
    expect(workers).toHaveLength(2);
    expect(workers[1]!.sent.some((m) => m.op === 'open')).toBe(true);

    ac.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
    await tick();
    expect(workers[1]!.terminated).toBe(true);
    expect(workers[1]!.terminations).toBe(1);

    expect(await source.readWindow(0, 1.5)).toEqual(reference(0, 1.5));
    expect(workers).toHaveLength(3);
    expect(workers[2]!.sent.filter((m) => m.op === 'open')).toHaveLength(1);
    source.close?.();
  });

  it('aborting one of two concurrent restart waiters leaves the shared restart running for the other', async () => {
    const workers: ScriptedWorker[] = [];
    const factory = (): Worker => {
      const w = workers.length === 0 ? scriptedWorker() : scriptedWorker({ holdOpen: true });
      workers.push(w);
      return asWorker(w);
    };
    const source = await openSourceInWorker(blob(), { worker: factory });
    workers[0]!.fire('error', { message: 'gone' });
    const ac = new AbortController();
    const a = source.readWindow(0, 1.5, ac.signal);
    const b = source.readWindow(0, 1.5);
    await tick();
    expect(workers).toHaveLength(2);

    ac.abort();
    await expect(a).rejects.toMatchObject({ code: 'ABORTED' });
    expect(workers[1]!.terminated).toBe(false);
    workers[1]!.releaseOpen();
    expect(await b).toEqual(reference(0, 1.5));
    expect(workers).toHaveLength(2);
    expect(workers[1]!.terminated).toBe(false);
    source.close?.();
  });

  it('an aborted read sends cancel for its id and keeps the session usable', async () => {
    const workers: ScriptedWorker[] = [];
    const factory = (): Worker => {
      const w = scriptedWorker({ holdRead: 1 });
      workers.push(w);
      return asWorker(w);
    };
    const source = await openSourceInWorker(blob(), { worker: factory });
    const ac = new AbortController();
    const pending = source.readWindow(0, 1.5, ac.signal);
    await tick();
    const read = workers[0]!.sent.find((m): m is Extract<ToWorker, { op: 'read' }> => m.op === 'read');
    expect(read).toBeDefined();
    ac.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
    expect(workers[0]!.sent).toContainEqual({ op: 'cancel', id: read!.id });
    expect(workers[0]!.terminated).toBe(false);
    expect(await source.readWindow(0, 1.5)).toEqual(reference(0, 1.5));
    expect(workers).toHaveLength(1);
    source.close?.();
  });

  it('close terminates the owned worker, rejects pending and later calls, and is idempotent', async () => {
    const workers: ScriptedWorker[] = [];
    const factory = (): Worker => {
      const w = scriptedWorker({ holdRead: 1 });
      workers.push(w);
      return asWorker(w);
    };
    const source = await openSourceInWorker(blob(), { worker: factory });
    const pending = source.readWindow(0, 1.5);
    await tick();
    expect(workers[0]!.sent.some((m) => m.op === 'read')).toBe(true);
    source.close?.();
    await expect(pending).rejects.toMatchObject({ code: 'IO', message: expect.stringMatching(/closed/) });
    expect(workers[0]!.terminated).toBe(true);
    expect(workers[0]!.terminations).toBe(1);
    expect(workers[0]!.sent.some((m) => m.op === 'close')).toBe(true);

    await expect(source.readWindow(0, 1.5)).rejects.toMatchObject({ code: 'IO', message: expect.stringMatching(/closed/) });
    await expect(source.fontSection!()).rejects.toMatchObject({ code: 'IO', message: expect.stringMatching(/closed/) });
    const sentBefore = workers[0]!.sent.length;
    source.prefetch?.(0, 1);
    expect(workers[0]!.sent.length).toBe(sentBefore);
    source.close?.();
    expect(workers[0]!.terminations).toBe(1);
  });

  it('close during a restart cancels the reopen and leaves nothing pending or scheduled', async () => {
    const workers: ScriptedWorker[] = [];
    const factory = (): Worker => {
      const w = workers.length === 0 ? scriptedWorker() : scriptedWorker({ holdOpen: true });
      workers.push(w);
      return asWorker(w);
    };
    const source: SubtitleSource = await openSourceInWorker(blob(), { worker: factory });
    workers[0]!.fire('error', { message: 'gone' });
    const pending = source.readWindow(0, 1.5);
    await tick();
    expect(workers).toHaveLength(2);
    expect(workers[1]!.sent.filter((m) => m.op === 'open')).toHaveLength(1);

    source.close?.();
    await expect(pending).rejects.toMatchObject({ code: 'IO', message: expect.stringMatching(/closed/) });
    await tick();
    expect(workers[1]!.terminated).toBe(true);
    expect(workers[1]!.terminations).toBe(1);
    await expect(source.readWindow(0, 1.5)).rejects.toMatchObject({ code: 'IO', message: expect.stringMatching(/closed/) });
    expect(workers).toHaveLength(2);
  });
});
