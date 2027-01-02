import { afterEach, describe, expect, it, vi } from 'vitest';

import { prepareLine } from '../src/anim/Prepared';
import { CanvasPath } from '../src/canvas/CanvasPath';
import { resetCanvasSupport } from '../src/canvas/raster';
import { AUTO_LOAD } from '../src/canvas/eligibility';
import type { RenderMode } from '../src/canvas/types';
import { parseScript } from '../src/parser/ScriptParser';
import { Overlay } from '../src/render/Overlay';

/** A canvas double with the features the capability probe asks for. */
class FakeCanvas {
  constructor(public width: number, public height: number) {}
  getContext() { return { filter: 'none', letterSpacing: '0px', measureText: () => ({ width: 10, fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2 }) }; }
}
afterEach(() => { vi.unstubAllGlobals(); resetCanvasSupport(); document.body.innerHTML = ''; });

const HEAD = '[Script Info]\nPlayResX: 640\nPlayResY: 360\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,10,10,10,1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
const lines = (n: number, tag = '\\pos(5,5)\\blur2') => {
  const sc = parseScript(HEAD + Array.from({ length: n }, (_v, i) => `Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\an5${tag}}${String.fromCharCode(65 + (i % 26))}\n`).join(''));
  return sc.events.map((e) => prepareLine(e, sc.styles, sc.info));
};
const path = (mode: RenderMode) => new CanvasPath(new Overlay(document.body, 1), () => mode, 1 << 20);

describe('canvas routing', () => {
  it("'auto' stays DOM in a light scene and switches a heavy one; a line keeps its path for its whole life", () => {
    vi.stubGlobal('OffscreenCanvas', FakeCanvas);
    const p = path('auto');
    expect(p.enabled).toBe(true);
    const few = lines(3);
    expect(p.route(few, 1000)).toEqual([false, false, false]);
    const many = lines(AUTO_LOAD + 2); // a plain particle scores 1
    const routed = p.route(many, 1100);
    expect(routed.slice(0, 3)).toEqual([false, false, false]); // these three were already decided (same ids as before)
    expect(routed.slice(3).every(Boolean)).toBe(true);
    // the scene lightens: lines already on the canvas stay there
    expect(p.route(many.slice(3, 5), 1200)).toEqual([true, true]);
  });

  it("'canvas' takes every qualifying line, 'dom' none, and non-qualifying lines never go to the canvas", () => {
    vi.stubGlobal('OffscreenCanvas', FakeCanvas);
    const mixed = [...lines(2), ...lines(1, '\\pos(1,1)\\frx30')];
    expect(path('canvas').route(mixed, 0)).toEqual([true, true, false]);
    expect(path('dom').route(mixed, 0)).toEqual([false, false, false]);
  });

  it('without canvas support everything is DOM, whatever the mode', () => {
    const p = path('canvas'); // jsdom: no OffscreenCanvas, no 2D context
    expect(p.enabled).toBe(false);
    expect(p.route(lines(5), 0).some(Boolean)).toBe(false);
  });
});

describe('drawing lines stay out of the canvas path early', () => {
  const mixed = (plain: number, drawings: number, plainTag = '\\pos(5,5)\\blur2') => {
    const body = Array.from({ length: plain }, (_v, i) => `Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\an5${plainTag}}${String.fromCharCode(65 + (i % 26))}\n`).join('')
      + Array.from({ length: drawings }, (i) => `Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\an5\\pos(10,10)\\p1}m 0 0 l 10 0 10 10 0 10 ${i}\n`).join('');
    const sc = parseScript(HEAD + body);
    return sc.events.map((e) => prepareLine(e, sc.styles, sc.info));
  };

  it('routes drawing lines to DOM without touching eligibility memo or load, preserving offGpuWhy', () => {
    vi.stubGlobal('OffscreenCanvas', FakeCanvas);
    const visible = mixed(3, 4, '\\pos(5,5)\\frx30'); // plain lines are ineligible (3D rotation), drawings are DOM too
    const p = path('auto');
    const layer = (p as unknown as { layer: { gl: unknown } }).layer;
    layer.gl = { lost: false }; // WebGL2 batch present: non-canvas lines are counted by reason
    const routed = p.route(visible, 1000);
    expect(routed).toEqual([false, false, false, false, false, false, false]);
    expect(p.stats().offGpu).toBe(7);
    expect(p.stats().offGpuWhy.drawing).toBe(4);
    expect(p.stats().offGpuWhy['tag frx']).toBe(3);
    // drawing lines skipped analyzeLine/lineMemo entirely
    for (const l of visible.slice(3)) expect(l.memo ?? undefined).toBeUndefined();
    // the same visible lines routed again keep their decision and are not counted again
    expect(p.route(visible, 1100)).toEqual(routed);
    expect(p.stats().offGpu).toBe(7);
    expect(p.stats().offGpuWhy.drawing).toBe(4);
  });

  it('does not let drawing lines change the load threshold for qualifying lines', () => {
    vi.stubGlobal('OffscreenCanvas', FakeCanvas);
    const p = path('auto');
    const below = mixed(AUTO_LOAD - 1, 6);
    expect(p.route(below, 0).some(Boolean)).toBe(false);
    const p2 = path('auto');
    const at = mixed(AUTO_LOAD, 6);
    expect(p2.route(at, 0).slice(0, AUTO_LOAD).every(Boolean)).toBe(true);
    expect(p2.route(at, 0).slice(AUTO_LOAD).some(Boolean)).toBe(false);
    const p3 = path('canvas');
    expect(p3.route(mixed(1, 3), 0)).toEqual([true, false, false, false]);
  });
});

describe('sprite cache and the first render', () => {
  const env = (devScale: number) => ({ layout: { width: 640, height: 360 }, devScale } as never);
  const sprite = { canvas: { width: 1, height: 1 }, w: 1, h: 1, boxW: 1, ox: 0, oy: 0, bytes: 10 };

  it('keeps what the look-ahead built before the first canvas frame, and clears only when the raster scale really changes', () => {
    vi.stubGlobal('OffscreenCanvas', FakeCanvas);
    const p = path('canvas');
    p.cache.store('built-ahead', () => sprite as never);
    p.render([], env(0.5));
    expect(p.cache.size).toBe(1);
    p.render([], env(0.5));
    expect(p.cache.size).toBe(1);
    p.render([], env(1));
    expect(p.cache.size).toBe(0);
  });
});

