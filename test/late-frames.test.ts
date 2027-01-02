import { afterEach, describe, expect, it, vi } from 'vitest';

import { create } from '../src/index';
import { LateFrameMeter } from '../src/core/FrameStats';
import { ScriptHost } from '../src/core/ScriptHost';

const rafHarness = () => {
  let next = 1;
  const queue = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => {
    const id = next++;
    queue.set(id, cb);
    return id;
  }));
  vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => { queue.delete(id); }));
  return {
    step(now: number): void {
      const entries = [...queue.entries()];
      queue.clear();
      for (const [, cb] of entries) cb(now);
    },
    pending: () => queue.size,
  };
};

const box = (): HTMLElement => {
  const el = document.createElement('div');
  Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => 640 });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 360 });
  document.body.appendChild(el);
  return el;
};

const SUB = [
  '[Script Info]', 'PlayResX: 640', 'PlayResY: 360', '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,10,10,10,1', '',
  '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  'Dialogue: 0,0:00:00.00,0:00:10.00,Default,,0,0,0,,Hello',
].join('\n');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('LateFrameMeter', () => {
  it('measures lateness against the media clock and target budget, counting half-budget and full-budget frames', () => {
    const m = new LateFrameMeter();
    m.record(1000, 1005, 0, 40);    // 5 ms late (not late)
    m.record(1040, 1045, 40, 40);   // 5 ms
    m.record(1080, 1115, 80, 40);   // 35 ms > 20 (late), <= 40
    m.record(1120, 1175, 120, 40);  // 55 ms > 40 (late1)
    const s = m.snapshot();
    expect(s.samples).toBe(4);
    expect(s.lateFrames).toBe(2);
    expect(s.late1Frames).toBe(1);
    expect(s.maxLateMs).toBe(55);
    expect(s.frameBudgetMs).toBe(40);
    expect(s.frameGap).toEqual({ p50: 40, p95: 40, samples: 3 });
    expect(s.drawMs.samples).toBe(4);
    expect(s.drawMs.max).toBe(55);
  });

  it('re-anchors on seeks, repeated/backward time and pauses instead of accumulating false lateness', () => {
    const m = new LateFrameMeter();
    m.record(0, 5, 0, 40);
    m.record(40, 45, 40, 40);
    // forward seek: 10 s media jump in 40 ms wall
    m.record(80, 85, 10040, 40);
    expect(m.snapshot().maxLateMs).toBe(5);
    // same media time redrawn later (force refresh / onReady): re-anchored, not counted against the old anchor
    m.record(5000, 5006, 10040, 40);
    expect(m.snapshot().maxLateMs).toBe(6);
    // backward seek
    m.record(5040, 5045, 2000, 40);
    expect(m.snapshot().maxLateMs).toBe(6);
    // hidden-tab gap is not a frame-pacing gap
    m.record(20000, 20005, 2000 + 14960 / 1, 40);
    expect(m.snapshot().frameGap.p95).toBeLessThan(250);
  });

  it('accounts for playback rate and keeps a rolling window', () => {
    const m = new LateFrameMeter(2);
    m.record(0, 4, 0, 40, 2);       // 2x media advance
    m.record(40, 44, 80, 40, 2);
    m.record(80, 84, 160, 40, 2);
    expect(m.snapshot().samples).toBe(2);
    expect(m.snapshot().lateFrames).toBe(0);
    expect(m.snapshot().frameGap.samples).toBe(2);
    // a fast media clock with slow draw still reports the draw overrun
    m.record(120, 190, 240, 40, 2);
    expect(m.snapshot().lateFrames).toBe(1);
    expect(m.snapshot().late1Frames).toBe(1);
    expect(m.snapshot().maxLateMs).toBe(70);
  });
});

describe('Renderer late-frame metrics', () => {
  it('reports wall-clock lateness for custom clock rAF playback, including slow frames and draw time', () => {
    const raf = rafHarness();
    let wall = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    const par = create({ container: box(), subtitle: SUB, clock: () => wall / 1000, fps: 25 });
    let drawDelay = 5;
    const update = ScriptHost.prototype.update;
    vi.spyOn(ScriptHost.prototype, 'update').mockImplementation(function (this: ScriptHost, ms) {
      wall += drawDelay;
      update.call(this, ms);
    });
    try {
      // first frame at wall 0 (media 0), then one every 40 ms with media following wall
      for (let k = 0; k < 5; k++) {
        wall = k * 40;
        raf.step(k * 40);
      }
      let r = par.getMetrics().render;
      expect(r.frameBudgetMs).toBe(40);
      expect(r.lateFrames).toBe(0);
      expect(r.late1Frames).toBe(0);
      expect(r.drawMs.p50).toBe(5);
      expect(r.drawMs.samples).toBe(5);
      expect(r.frameGap.p50).toBe(40);
      expect(r.frameGap.samples).toBe(4);
      expect(r.maxLateMs).toBe(5);

      drawDelay = 70;
      wall = 200;
      raf.step(200);
      r = par.getMetrics().render;
      expect(r.lateFrames).toBe(1);
      expect(r.late1Frames).toBe(1);
      expect(r.maxLateMs).toBe(70);
      expect(r.drawMs.max).toBe(70);
    } finally {
      par.destroy();
    }
  });

  it('uses videoFps as the budget for manual renderAt frames and ignores repeated/seek draws', () => {
    let wall = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    const par = create({ container: box(), subtitle: SUB, videoFps: 25, renderMode: 'dom' });
    let drawDelay = 5;
    const update = ScriptHost.prototype.update;
    vi.spyOn(ScriptHost.prototype, 'update').mockImplementation(function (this: ScriptHost, ms) {
      wall += drawDelay;
      update.call(this, ms);
    });
    try {
      for (let k = 0; k < 4; k++) {
        wall = 100 + k * 40;
        par.renderAt(k * 0.04);
      }
      let r = par.getMetrics().render;
      expect(r.frameBudgetMs).toBe(40);
      expect(r.lateFrames).toBe(0);
      expect(r.maxLateMs).toBe(5);
      expect(r.drawMs.samples).toBe(4);

      drawDelay = 55;
      wall = 260;
      par.renderAt(0.16);
      r = par.getMetrics().render;
      expect(r.late1Frames).toBe(1);
      expect(r.maxLateMs).toBe(55);

      // a seek/back jump and a repeated time do not create giant lateness
      par.renderAt(5);
      par.renderAt(5);
      expect(par.getMetrics().render.maxLateMs).toBeLessThanOrEqual(60);
    } finally {
      par.destroy();
    }
  });

  it('measures requestVideoFrameCallback playback with the videoFps budget', () => {
    const raf = rafHarness(); // LoadMeter's probe: no ticks needed here
    let wall = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    const container = box();
    const video = document.createElement('video');
    container.appendChild(video);
    Object.defineProperty(video, 'videoWidth', { value: 640 });
    Object.defineProperty(video, 'videoHeight', { value: 360 });
    Object.defineProperty(video, 'clientWidth', { value: 640 });
    Object.defineProperty(video, 'clientHeight', { value: 360 });
    Object.defineProperty(video, 'currentTime', { value: 0, writable: true });
    Object.defineProperty(video, 'paused', { value: false });
    Object.defineProperty(video, 'ended', { value: false });
    const callbacks: Array<(now: number, meta: { mediaTime: number }) => void> = [];
    Object.defineProperty(video, 'requestVideoFrameCallback', {
      value: (cb: (now: number, meta: { mediaTime: number }) => void) => { callbacks.push(cb); return callbacks.length; },
    });
    Object.defineProperty(video, 'cancelVideoFrameCallback', { value: () => undefined });
    const par = create({ video, subtitle: SUB, videoFps: 25 });
    let drawDelay = 5;
    const update = ScriptHost.prototype.update;
    vi.spyOn(ScriptHost.prototype, 'update').mockImplementation(function (this: ScriptHost, ms) {
      wall += drawDelay;
      update.call(this, ms);
    });
    try {
      for (let k = 0; k < 4; k++) {
        wall = k * 40;
        const cb = callbacks.shift()!;
        cb(k * 40, { mediaTime: k * 0.04 });
      }
      let r = par.getMetrics().render;
      expect(r.frameBudgetMs).toBe(40);
      expect(r.lateFrames).toBe(0);
      expect(r.maxLateMs).toBe(5);
      expect(r.drawMs.samples).toBeGreaterThanOrEqual(4);

      drawDelay = 60;
      wall = 160;
      callbacks.shift()!(160, { mediaTime: 0.16 });
      r = par.getMetrics().render;
      expect(r.late1Frames).toBe(1);
      expect(r.maxLateMs).toBe(60);
    } finally {
      par.destroy();
      expect(raf.pending()).toBe(0);
    }
  });

  it('includes LoadMeter.late while the loop runs', () => {
    const raf = rafHarness();
    let wall = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => wall);
    const par = create({ container: box(), clock: () => wall / 1000, fps: 'auto' });
    try {
      let t = 0;
      for (let k = 0; k < 36; k++) {
        wall = t; raf.step(t); t += 16.7;
      }
      for (let k = 0; k < 20; k++) {
        wall = t; raf.step(t); t += 60;
      }
      const r = par.getMetrics().render;
      expect(r.loadLate).toBeGreaterThan(0.3);
      expect(r.loadLate).toBeLessThanOrEqual(1);
    } finally {
      par.destroy();
    }
    expect(raf.pending()).toBe(0);
  });
});
