// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { WindowFeed } from '../src/core/WindowFeed';
import { msOf } from '../src/core/time';
import { inWindow, type ReadWindowOptions, type SubtitleSource } from '../src/source';
import type { AssEvent, ScriptInfo } from '../src/types/script';

const INFO = {} as ScriptInfo;
const ev = (index: number, start: number, end: number, text = `L${index}`): AssEvent => ({
  id: String(index), index, layer: 0, start, end, style: 'Default', name: '', marginL: 0, marginR: 0, marginV: 0, effect: '', text,
}) as AssEvent;

interface Req {
  t0: number;
  t1: number;
  signal?: AbortSignal;
  opts?: ReadWindowOptions;
  resolve: (override?: AssEvent[]) => void;
}
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const fakeSource = (events: AssEvent[], duration: number, honorDelta = false) => {
  const calls: Req[] = [];
  let closed = false;
  const source: SubtitleSource = {
    kind: 'fake', script: { info: INFO, styles: new Map(), warnings: [] }, duration, eventCount: events.length,
    readWindow: (t0, t1, signal, opts) => new Promise<AssEvent[]>((ok, no) => {
      let settled = false;
      const req: Req = {
        t0, t1, signal, opts,
        resolve: (override) => {
          if (settled) return;
          settled = true;
          ok(override ?? events.filter((e) => inWindow(e, t0, t1) && (!honorDelta || opts?.minStartMs === undefined || msOf(e.start) >= opts.minStartMs)));
        },
      };
      calls.push(req);
      signal?.addEventListener('abort', () => {
        if (settled) return;
        settled = true;
        no(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }),
    stats: () => ({ bytesRead: 0, decodeMs: 0 }),
    close: () => { closed = true; },
  };
  return { source, calls, isClosed: () => closed };
};

const collector = () => {
  const changes: Array<{ added: number[]; removed: number[] }> = [];
  const errors: unknown[] = [];
  return { changes, errors, hooks: { onChange: (a: AssEvent[], r: number[]) => changes.push({ added: a.map((e) => e.index), removed: [...r] }), onError: (e: unknown) => errors.push(e) } };
};

describe('WindowFeed delta reads, long and boundary events', () => {
  it('forward growth asks only the missing suffix with minStartMs and never re-adds long events', async () => {
    const events = [
      ev(0, 5, 20), // long sign spanning everything
      ev(1, 9.9, 10.2),
      ev(2, 10, 11),
      ev(3, 10.3, 10.5), // starts exactly at the delta boundary
      ev(4, 10.29, 10.3), // ends exactly at the boundary
      ev(5, 10.5, 11),
      ev(6, 11.5, 11.6),
      ev(7, 12.8, 12.9), // starts exactly at the delta end
      ev(8, 10.35, 10.4),
    ];
    const src = fakeSource(events, 30);
    const h = collector();
    const feed = new WindowFeed(src.source, h.hooks, 12);
    feed.update(10_000);
    expect([src.calls[0].t0, src.calls[0].t1]).toEqual([9.9, 10.3]);
    expect(src.calls[0].opts).toBeUndefined();
    src.calls[0].resolve();
    await tick();
    expect([...feed.events]).toContain(events[0]);
    expect(h.changes[0].added.sort((a, b) => a - b)).toEqual([0, 1, 2, 4]);

    feed.update(10_000);
    expect(src.calls).toHaveLength(2);
    expect([src.calls[1].t0, src.calls[1].t1]).toEqual([10.3, 12.8]);
    expect(src.calls[1].opts).toEqual({ minStartMs: 10_300 });
    src.calls[1].resolve();
    await tick();
    // 0 (long), 2 and 4 were already loaded; 3 (start == a) is new; 7 (start == b) is outside.
    expect(h.changes[1].added.sort((a, b) => a - b)).toEqual([3, 5, 6, 8]);
    expect([...feed.events].map((e) => e.index).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 8]);
    expect(h.errors).toEqual([]);
  });

  it('a source that honors minStartMs skips long events before they are sent', async () => {
    const events = [ev(0, 5, 20), ev(1, 10.3, 10.5), ev(2, 10.35, 10.4)];
    const src = fakeSource(events, 30, true);
    const h = collector();
    const feed = new WindowFeed(src.source, h.hooks, 12);
    feed.update(10_000);
    src.calls[0].resolve([events[0]]);
    await tick();
    feed.update(10_000);
    src.calls[1].resolve();
    await tick();
    expect(src.calls[1].opts).toEqual({ minStartMs: 10_300 });
    expect(h.changes[1].added.sort((a, b) => a - b)).toEqual([1, 2]);
  });

  it('backward growth requests the full intersecting set (events starting before the range included)', async () => {
    const events = [ev(0, 7.5, 9.8), ev(1, 9.9, 10.2), ev(2, 10, 11), ev(3, 8.5, 9.9)];
    const src = fakeSource(events, 30);
    const h = collector();
    const feed = new WindowFeed(src.source, h.hooks, 1);
    feed.update(10_000);
    src.calls[0].resolve();
    await tick();
    feed.update(10_000);
    expect([src.calls[1].t0, src.calls[1].t1]).toEqual([10.3, 10.833]);
    src.calls[1].resolve();
    await tick();

    feed.update(9920);
    expect(src.calls).toHaveLength(3);
    expect(src.calls[2].t0).toBeCloseTo(9.753, 6);
    expect(src.calls[2].t1).toBe(9.9);
    expect(src.calls[2].opts).toBeUndefined();
    src.calls[2].resolve();
    await tick();
    expect(h.changes[2].added.sort((a, b) => a - b)).toEqual([0, 3]);
    expect(feed.stats().windowRange).toEqual([9.753, 10.833]);
  });

  it('prepare computes [a,b] \\ [lo,hi] as two missing pieces (backward full, forward filtered)', async () => {
    const events = [ev(0, 8, 8.5), ev(1, 9.95, 10), ev(2, 10.35, 10.4), ev(3, 15, 16)];
    const src = fakeSource(events, 30);
    const h = collector();
    const feed = new WindowFeed(src.source, h.hooks, 12);
    feed.update(10_000);
    src.calls[0].resolve();
    await tick();
    feed.prepare(10_200);
    expect(src.calls).toHaveLength(3);
    const pieces = src.calls.slice(1).map((c) => ({ t0: c.t0, t1: c.t1, opts: c.opts })).sort((a, b) => a.t0 - b.t0);
    expect(pieces).toEqual([
      { t0: 8.2, t1: 9.9, opts: undefined },
      { t0: 10.3, t1: 20.2, opts: { minStartMs: 10_300 } },
    ]);
    src.calls[1].resolve();
    src.calls[2].resolve();
    await tick();
    expect(feed.stats().windowRange).toEqual([8.2, 20.2]);
    const ids = [...feed.events].map((e) => e.index).sort((a, b) => a - b);
    expect(ids).toEqual([0, 1, 2, 3]);
  });

  it('sparse scripts keep the base quick window and slice sizes', async () => {
    const events = Array.from({ length: 100 }, (_v, i) => ev(i, i, i + 1.5));
    const src = fakeSource(events, 101);
    const h = collector();
    const feed = new WindowFeed(src.source, h.hooks, 12);
    feed.update(20_000);
    expect([src.calls[0].t0, src.calls[0].t1]).toEqual([19.9, 20.3]);
    src.calls[0].resolve();
    await tick();
    feed.update(20_000);
    expect([src.calls[1].t0, src.calls[1].t1]).toEqual([20.3, 22.8]);
  });

  it('dense scripts derive a smaller window from the event budget and keep windowEvents bounded', async () => {
    const events: AssEvent[] = [];
    for (let i = 0; i < 30_000; i++) {
      const ms = Math.floor(i * 1000 / 30_000);
      events.push(ev(i, ms / 1000, (ms + 1) / 1000));
    }
    const src = fakeSource(events, 1);
    const h = collector();
    const feed = new WindowFeed(src.source, h.hooks, 12);
    feed.update(100);
    expect([src.calls[0].t0, src.calls[0].t1]).toEqual([0, 0.4]);
    src.calls[0].resolve();
    await tick();
    const first = feed.stats();
    expect(first.windowEvents).toBeLessThanOrEqual(12_000);
    expect(first.windowEvents).toBeGreaterThan(8000);
    expect(first.windowRange![0]).toBeGreaterThan(0);

    feed.update(500);
    const last = src.calls[src.calls.length - 1];
    expect(last.t0).toBeGreaterThan(0.4);
    expect(last.t1).toBeLessThan(0.75);
    expect(last.t1 - last.t0).toBeLessThan(0.3);
    last.resolve();
    await tick();
    expect(feed.stats().windowEvents).toBeLessThanOrEqual(12_000);
  });

  it('random playback and seeks keep covers(t) exact across sparse, dense, mixed and giant-event sources', async () => {
    const live = (events: AssEvent[], duration: number): SubtitleSource => ({
      kind: 'live', script: { info: INFO, styles: new Map(), warnings: [] }, duration, eventCount: events.length,
      readWindow: async (t0, t1, _signal, opts) => events.filter((e) => inWindow(e, t0, t1) && (opts?.minStartMs === undefined || msOf(e.start) >= opts.minStartMs)),
      stats: () => ({ bytesRead: 0, decodeMs: 0 }),
    });
    const families: Array<{ name: string; events: AssEvent[]; duration: number }> = [
      { name: 'sparse', events: Array.from({ length: 80 }, (_v, i) => ev(i, i * 0.5, i * 0.5 + 0.4)), duration: 45 },
      { name: 'dense', events: Array.from({ length: 3000 }, (_v, i) => { const s = (i % 300) * 0.01; return ev(i, s, s + 0.03); }), duration: 3.2 },
      { name: 'mixed', events: [
        ...Array.from({ length: 300 }, (_v, i) => ev(i, 5 + (i % 100) * 0.005, 5.01 + (i % 100) * 0.005)),
        ...Array.from({ length: 30 }, (_v, i) => ev(300 + i, 20 + i * 0.5, 20 + i * 0.5 + 0.4)),
        ev(400, 0, 30), ev(401, 2, 2.05),
      ], duration: 35 },
      { name: 'giant', events: [ev(0, 0, 100), ...Array.from({ length: 60 }, (_v, i) => ev(i + 1, i * 0.2, i * 0.2 + 0.1))], duration: 100 },
    ];
    let seed = 11;
    const rnd = (n: number): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
    for (const fam of families) {
      for (const ws of [1, 6, 12]) {
        const feed = new WindowFeed(live(fam.events, fam.duration), { onChange: () => undefined, onError: (e) => { throw e; } }, ws);
        let t = 0;
        for (let step = 0; step < 50; step++) {
          t = step < 30 ? Math.min(fam.duration * 1000, t + 100 + rnd(600)) : rnd(Math.round(fam.duration * 1000) + 200);
          feed.update(t);
          if (step % 7 === 0) feed.prepare(t + rnd(1000));
          await Promise.resolve();
          await Promise.resolve();
          if (feed.covers(t)) {
            const start = msOf(t / 1000);
            const msT = t;
            const want = fam.events.filter((e) => msOf(e.start) <= msT && msT < msOf(e.end)).map((e) => e.index).sort((a, b) => a - b);
            const got = [...feed.events].filter((e) => msOf(e.start) <= msT && msT < msOf(e.end)).map((e) => e.index).sort((a, b) => a - b);
            expect(got, `${fam.name} ws=${ws} step=${step} t=${t} start=${start}`).toEqual(want);
          }
        }
        feed.dispose();
      }
    }
  });


  it('byte budget shrinks the window when events are few but huge', async () => {
    const big = 'x'.repeat(60_000);
    const events: AssEvent[] = [];
    for (let i = 0; i < 60; i++) events.push(ev(i, (900 + i * 5) / 1000, (910 + i * 5) / 1000, big));
    const src = fakeSource(events, 5);
    const h = collector();
    const feed = new WindowFeed(src.source, h.hooks, 12);
    feed.update(1000);
    expect([src.calls[0].t0, src.calls[0].t1]).toEqual([0.9, 1.3]);
    src.calls[0].resolve();
    await tick();
    feed.update(2000);
    expect(src.calls).toHaveLength(2);
    expect(src.calls[1].t1 - src.calls[1].t0).toBeLessThan(0.36);
  });

});
