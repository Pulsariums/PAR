import { describe, expect, it } from 'vitest';

import { diffFrames, overBlack } from '../site/src/bench/diff';
import { fmtTime, heavyRegions, parseRanges, parseTime } from '../site/src/bench/regions';
import { baselineRow, isResult, SCHEMA, summaryText, type BenchResult } from '../site/src/bench/result';
import { sampleTimes } from '../site/src/bench/runner';
import type { Frame, Sampled } from '../site/src/bench/sampler';
import { causesOf, medianRun, quantile, summarize } from '../site/src/bench/summary';
import { variantById, VARIANTS } from '../site/src/bench/variants';

const row = (s: number, visible: number, buildMs = 0, newKeys = 0) => ({ s, starts: 0, visible, requests: 0, keys: 0, newKeys, buildMs });
const frame = (at: number, gap: number, media: number, extra: Partial<Frame> = {}): Frame => ({
  at, gap, media, videoMedia: media, parMedia: media, parMs: 1, prepareMs: null, sceneMs: null, domMs: null, canvasMs: null, lines: 1, domLines: 1, canvasLines: 0,
  pending: 0, missing: 0, built: 0, missed: 0, stalls: 0, hits: 0, misses: 0, evictions: 0, shed: 0, dropped: 0, fillMpx: 0, spriteMB: 0, heapMB: 10,
  compositeMs: 0, readyS: 5, held: 0, stallMs: 0, busyPct: 0, ...extra,
});
const sampled = (frames: Frame[], extra: Partial<Sampled> = {}): Sampled => ({ frames, loafs: [], loafSupported: true, heapStart: 10, heapEnd: 12, heapMax: 15, droppedVideo: null, ...extra });

describe('bench regions', () => {
  it('merges heavy seconds closer than 4 s, pads one second before, and ranks by work', () => {
    const rows = [row(10, 40), row(11, 40), row(14, 50), row(30, 2), row(100, 1, 80), row(101, 1, 80)];
    const r = heavyRegions(rows, 200);
    expect(r.map((x) => [x.start, x.end])).toEqual([[9, 15], [99, 103]]);
    expect(r[0]).toMatchObject({ peak: 50, manual: false });
    expect(r[1]!.buildMs).toBe(160);
  });

  it('gives nothing for a light file and keeps a short region at least 4 s long', () => {
    expect(heavyRegions([row(1, 3), row(2, 2)], 10)).toEqual([]);
    expect(heavyRegions([row(5, 1, 0, 60)], 100)[0]).toMatchObject({ start: 4, end: 8 });
  });

  it('reads and writes times', () => {
    expect(parseTime('75')).toBe(75);
    expect(parseTime('1:15.5')).toBe(75.5);
    expect(parseTime('0:22:10')).toBe(1330);
    expect(parseTime('x')).toBeNaN();
    expect(fmtTime(75)).toBe('1:15');
    expect(fmtTime(1330)).toBe('22:10');
    expect(fmtTime(3725)).toBe('1:02:05');
    expect(parseRanges('15-88,22:10-23:11,9-3').map((r) => [r.start, r.end])).toEqual([[15, 88], [1330, 1391]]);
  });
});

describe('bench numbers', () => {
  it('counts only frames inside the region and computes fps, percentiles and slow frames', () => {
    const frames = [frame(10, 16.7, 0.5), ...Array.from({ length: 58 }, (_, i) => frame(30 + i * 16.7, 16.7, 1 + i / 60)), frame(1000, 60, 1.99, { built: 9 }), frame(1050, 16, 2.5)];
    const s = summarize(sampled(frames), 1, 2);
    expect(s.frames).toBe(59);
    expect(s.over50).toBe(1);
    expect(s.over33).toBe(1);
    expect(s.frameMs.max).toBe(60);
    expect(s.built).toBe(9);
    expect(s.heapMB).toEqual({ start: 10, end: 12, max: 15 });
    expect(s.longFrames[0]).toMatchObject({ ms: 60 });
    expect(s.longFrames[0]!.causes.map((c) => c.kind)).toEqual(['par']);
    expect(s.series.at.length).toBeGreaterThan(0);
  });

  it('splits a long frame into what was measured: PAR, script, layout, GC, waiting sprites', () => {
    const f = frame(100, 60, 1, { parMs: 12, prepareMs: 9, heapMB: 20, missing: 2 });
    const loaf = [{ at: 45, dur: 55, scriptMs: 40, layoutMs: 10, top: [{ name: 'draw (par.js)', ms: 30 }] }];
    const r = causesOf(f, frame(40, 16, 0.9, { heapMB: 25 }), loaf, true);
    expect(r.causes).toEqual([
      { kind: 'par', ms: 12, detail: 'prepare 9' }, { kind: 'script', ms: 40 }, { kind: 'layout', ms: 10 },
      { kind: 'gc', mb: 5 }, { kind: 'pending', count: 2, detail: 'missing' },
    ]);
    expect(r.top[0]!.name).toBe('draw (par.js)');
    expect(causesOf(frame(100, 60, 1, { parMs: null }), null, [], true).causes).toEqual([{ kind: 'off-main' }]);
    expect(causesOf(frame(100, 60, 1, { parMs: null }), null, [], false).causes).toEqual([]);
  });

  it('counts frames where PAR showed an older video frame, and the largest lag', () => {
    const frames = [frame(0, 16, 1), frame(16, 16, 1.1, { videoMedia: 1.2, parMedia: 1.1 }), frame(32, 16, 1.2, { videoMedia: 1.3, parMedia: 1.2 })];
    const s = summarize(sampled(frames), 1, 2, 24, 42);
    expect(s.behindFrames).toBe(2);
    expect(s.behindMaxMs).toBe(Math.round(3 * 1000 / 24));
    expect(s.seekMs).toBe(42);
  });

  it('takes quantiles and the median run', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2);
    expect(quantile([], 0.9)).toBe(0);
    const runs = [40, 55, 50].map((fps) => ({ stats: { fps } as never as ReturnType<typeof summarize> }));
    expect(medianRun(runs).stats.fps).toBe(50);
  });

  it('spreads comparison frames over a region, each in the middle of a video frame', () => {
    const t = sampleTimes({ start: 10, end: 14 }, 4, 24);
    expect(t).toHaveLength(4);
    for (const x of t) expect(((x * 24) % 1).toFixed(2)).toBe('0.50');
    expect(t[0]! > 10 && t[3]! < 14).toBe(true);
  });
});

describe('bench pixels', () => {
  it('composites over black and measures the difference', () => {
    const img = (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
    const a = img(2, 1), b = img(2, 1);
    a.data.set([255, 255, 255, 255, 0, 0, 0, 0]);
    b.data.set([255, 255, 255, 128, 0, 0, 0, 0]);
    overBlack(a); overBlack(b);
    expect([...b.data.slice(0, 4)]).toEqual([128, 128, 128, 255]);
    const d = diffFrames(a, b);
    expect(d.over8).toBe(50);
    expect(d.mean).toBeCloseTo(127 / 2, 2);
    expect([...d.image.data.slice(0, 3)]).toEqual([230, 40, 40]);
    expect(() => diffFrames(a, img(1, 1))).toThrow();
  });
});

describe('bench result', () => {
  const stats = summarize(sampled([frame(0, 16, 1), frame(16, 16, 1.5)]), 1, 2);
  const res = (sha: string, fps: number): BenchResult => ({
    schema: SCHEMA, par: '0.3.12', at: '2026-12-28T20:00:00Z', env: { userAgent: 'x', cores: 4, memoryGB: 8, dpr: 1, gpu: 'Test GPU', softwareGpu: false },
    input: { sha, events: 10, durationS: 60, layout: [1920, 1080], video: null, fps: 23.976, fonts: 0, missingFonts: [] },
    settings: { variants: ['default'], repeat: 1, compareFrames: 0, leadS: 3 },
    rows: [{ region: { start: 1, end: 2 }, variant: 'default', runs: 1, stats: { ...stats, fps }, fpsAll: [fps] }], libass: [],
  });

  it('recognises its own JSON and pairs rows with a baseline of the same file only', () => {
    expect(isResult(res('a', 50))).toBe(true);
    expect(isResult({ schema: 'par-perf/1' })).toBe(false);
    const cur = res('a', 55);
    expect(baselineRow(res('a', 50), cur, cur.rows[0]!)?.stats.fps).toBe(50);
    expect(baselineRow(res('b', 50), cur, cur.rows[0]!)).toBeNull();
  });

  it('writes a one-line-per-row summary with the change against the baseline', () => {
    const text = summaryText(res('a', 55), res('a', 50));
    expect(text).toContain('PAR 0.3.12 · Test GPU');
    expect(text).toContain('fps 55 (+5)');
  });

  it('knows every setting by id', () => {
    for (const v of VARIANTS) expect(variantById(v.id)).toBe(v);
    expect(variantById('nope')).toBeNull();
  });
});
