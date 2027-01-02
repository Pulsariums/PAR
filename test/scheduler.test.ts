import { afterEach, describe, expect, it, vi } from 'vitest';

import { Scheduler } from '../src/clock/Scheduler';

interface RafHarness {
  pending: () => number;
  step: (now: number) => void;
  scheduled: Array<{ id: number; cb: FrameRequestCallback }>;
  cancel: ReturnType<typeof vi.fn>;
}

const rafHarness = (): RafHarness => {
  let next = 1;
  const queue = new Map<number, FrameRequestCallback>();
  const scheduled: Array<{ id: number; cb: FrameRequestCallback }> = [];
  const request = vi.fn((cb: FrameRequestCallback) => {
    const id = next++;
    queue.set(id, cb);
    scheduled.push({ id, cb });
    return id;
  });
  const cancel = vi.fn((id: number) => { queue.delete(id); });
  vi.stubGlobal('requestAnimationFrame', request);
  vi.stubGlobal('cancelAnimationFrame', cancel);
  const step = (now: number): void => {
    const entries = [...queue.entries()];
    queue.clear();
    for (const [, cb] of entries) cb(now);
  };
  return { pending: () => queue.size, step, scheduled, cancel };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Scheduler rAF loop', () => {
  it('keeps rendering after the callback throws and logs the failure once', () => {
    const raf = rafHarness();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const cb = vi.fn(() => { throw new Error('frame failed'); });
    const scheduler = new Scheduler(cb);
    scheduler.start();
    expect(raf.pending()).toBe(1);

    raf.step(0);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(raf.pending()).toBe(1);

    raf.step(16);
    raf.step(32);
    expect(cb).toHaveBeenCalledTimes(3);
    expect(error).toHaveBeenCalledTimes(1);

    scheduler.stop();
    expect(raf.pending()).toBe(0);
    expect(raf.cancel).toHaveBeenCalled();
    raf.step(48);
    expect(cb).toHaveBeenCalledTimes(3);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('does not call the callback after stop, and ignores a stale callback after restart', () => {
    const raf = rafHarness();
    let calls = 0;
    const scheduler = new Scheduler(() => {
      calls++;
      if (calls === 1) scheduler.stop();
    });
    scheduler.start();
    raf.step(0);
    expect(calls).toBe(1);
    expect(raf.pending()).toBe(0);
    raf.step(16);
    expect(calls).toBe(1);

    scheduler.start();
    const stale = raf.scheduled[raf.scheduled.length - 1]!.cb;
    scheduler.stop();
    scheduler.start();
    expect(raf.pending()).toBe(1);

    stale(16);
    expect(calls).toBe(1);
    expect(raf.pending()).toBe(1);

    raf.step(32);
    expect(calls).toBe(2);
    scheduler.stop();
  });

  it('configure from inside the callback does not leave two loops scheduled', () => {
    const raf = rafHarness();
    let configured = false;
    const scheduler = new Scheduler(() => {
      if (!configured) {
        configured = true;
        scheduler.configure(30, null);
      }
    });
    scheduler.start();
    expect(raf.pending()).toBe(1);
    raf.step(0);
    expect(configured).toBe(true);
    expect(raf.pending()).toBe(1);
    scheduler.stop();
  });

  it('keeps the fps cap and phase even when every callback throws', () => {
    const raf = rafHarness();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const emittedAt: number[] = [];
    let now = 0;
    const scheduler = new Scheduler(() => {
      emittedAt.push(now);
      throw new Error('frame failed');
    });
    scheduler.configure(30, null);
    scheduler.start();
    for (const t of [0, 16, 32, 48, 64, 80, 96, 112]) {
      now = t;
      raf.step(t);
    }
    expect(emittedAt).toEqual([0, 48, 80, 112]);
    expect(error).toHaveBeenCalledTimes(1);
    scheduler.stop();
  });
});

describe('Scheduler requestVideoFrameCallback loop', () => {
  it('continues after a throw, forwards metadata, and stops cleanly', () => {
    const cancel = vi.fn();
    const callbacks: Array<{ id: number; cb: (now: number, meta: { mediaTime: number; expectedDisplayTime?: number }) => void }> = [];
    const video = {
      requestVideoFrameCallback: (cb: (now: number, meta: { mediaTime: number; expectedDisplayTime?: number }) => void) => {
        const id = callbacks.length + 1;
        callbacks.push({ id, cb });
        return id;
      },
      cancelVideoFrameCallback: cancel,
    } as unknown as HTMLVideoElement;
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const seen: Array<{ time: number | null; meta?: unknown }> = [];
    const scheduler = new Scheduler((time, meta) => {
      seen.push({ time, meta });
      throw new Error('frame failed');
    });
    scheduler.setMetadataCapture(true);
    scheduler.configure('auto', video);
    scheduler.start();
    expect(callbacks).toHaveLength(1);

    callbacks[0]!.cb(10, { mediaTime: 1.5, expectedDisplayTime: 12 });
    expect(seen[0]).toEqual({ time: 1.5, meta: { now: 10, mediaTime: 1.5, expectedDisplayTime: 12 } });
    expect(callbacks).toHaveLength(2);

    callbacks[1]!.cb(20, { mediaTime: 2.5 });
    expect(seen[1]).toEqual({ time: 2.5, meta: { now: 20, mediaTime: 2.5 } });
    expect(callbacks).toHaveLength(3);
    expect(error).toHaveBeenCalledTimes(1);

    scheduler.stop();
    expect(cancel).toHaveBeenCalledWith(3);
    callbacks[2]!.cb(30, { mediaTime: 3.5 });
    expect(seen).toHaveLength(2);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
