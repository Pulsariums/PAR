import { afterEach, describe, expect, it } from 'vitest';

import { prepareLine, type PreparedLine } from '../src/anim/Prepared';
import { LineView, LineViewPool, lineViewShape } from '../src/render/LineView';
import type { LineEnv } from '../src/render/LineView';
import { parseScript } from '../src/parser/ScriptParser';

const HEAD = [
  '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1280', 'PlayResY: 720', 'WrapStyle: 0', '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,Arial,40,&H00FFFFFF,&H0000FFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,10,1',
  'Style: Box,Arial,40,&H00FFFFFF,&H0000FFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,3,2,1,2,10,10,10,1',
  'Style: BoxShadow,Arial,40,&H00FFFFFF,&H0000FFFF,&H80000000,&H00000000,0,0,0,0,100,100,0,0,3,2,4,2,10,10,10,1', '',
  '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
].join('\n');

const EVENTS = [
  'Dialogue: 0,0:00:00.00,0:00:05.00,Default,,0,0,0,,Alpha',
  'Dialogue: 3,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\pos(120,220)\\frz15\\frx20\\fry10\\fax0.2\\clip(50,60,300,400)\\bord2}Beta',
  'Dialogue: 0,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\blur2\\3a&H40&\\fscx120\\clip(10,20,100,80)}Plated One',
  'Dialogue: 2,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\blur6\\3a&H80&\\fscx80\\frz10\\pos(500,300)\\clip(20,30,200,120)}Plated Two',
  'Dialogue: 0,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\p1\\pos(10,20)\\fscx150}m 0 0 l 100 0 100 50 0 50',
  'Dialogue: 1,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\p1\\pos(50,60)\\frz20}m 10 10 l 60 10 60 90 10 90',
  'Dialogue: 0,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\kf100}Ka{\\kf100}ra',
  'Dialogue: 2,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\kf150\\pos(200,200)}Do{\\kf50}Re',
  'Dialogue: 0,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\clip(m 0 0 l 200 0 200 100 0 100)\\pos(10,10)}Vclip A',
  'Dialogue: 1,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\clip(m 20 30 l 100 30 100 120 20 120)\\pos(30,40)\\frz5}Vclip B',
  'Dialogue: 0,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\move(0,0,400,0,0,2000)\\fad(0,0)}Moving A',
  'Dialogue: 1,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\move(100,100,300,50,500,1500)\\fad(100,100)}Moving B',
  'Dialogue: 0,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\t(0,1000,\\clip(0,0,100,50))\\clip(0,0,50,50)}ClipT A',
  'Dialogue: 0,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\t(0,500,\\clip(10,10,90,40))\\clip(10,0,40,40)}ClipT B',
  'Dialogue: 0,0:00:00.00,0:00:05.00,Default,,0,0,0,,あいう',
  'Dialogue: 1,0:00:00.00,0:00:05.00,Default,,0,0,0,,漢字テスト',
  'Dialogue: 0,0:00:00.00,0:00:05.00,Box,,0,0,0,,Box A',
  'Dialogue: 1,0:00:00.00,0:00:05.00,Box,,0,0,0,,{\\pos(30,40)\\clip(0,0,80,80)}Box B',
  'Dialogue: 0,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\blur2\\3a&H40&}Mix A',
  'Dialogue: 1,0:00:00.00,0:00:05.00,BoxShadow,,0,0,0,,{\\blur3\\pos(20,30)}Mix B',
  'Dialogue: 0,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\bord0\\blur2}Glow A',
  'Dialogue: 1,0:00:00.00,0:00:05.00,Default,,0,0,0,,{\\bord0\\pos(20,30)}Plain B',
].join('\n');

const script = parseScript(HEAD + '\n' + EVENTS);
const lines: PreparedLine[] = script.events.map((e) => prepareLine(e, script.styles, script.info));
const line = (i: number): PreparedLine => lines[i]!;

const fallbackFonts = {
  resolve: () => ({ faceId: 'f1', family: '"F1", sans-serif', weight: 400, italic: false, ratio: 1 }),
  fallback: (faceId: string | null, cp: number) => (faceId === 'f1' && cp >= 0x2e80
    ? { faceId: 'f2', family: '"F2", serif', weight: 700, italic: false, ratio: 1.1 }
    : null),
};

const envFor = (fonts = fallbackFonts): LineEnv => ({
  layout: { width: 1280, height: 720 },
  styles: script.styles,
  borderScale: 1,
  blurScale: 1,
  devScale: 1,
  fonts: fonts as never,
});

/** Semantic DOM snapshot: tag/attributes/text with style declarations sorted and generated filter ids normalised. */
const snapshot = (el: Element): unknown => {
  const attrs: Record<string, string> = {};
  for (const a of Array.from(el.attributes)) {
    let v = a.value.replace(/par-(blur|carve)-\d+/g, 'par-$1-X');
    if (a.name === 'style') v = v.split(';').map((s) => s.trim()).filter(Boolean).sort().join('; ');
    attrs[a.name] = v;
  }
  return {
    tag: el.tagName,
    attrs,
    children: Array.from(el.childNodes).map((n) => (n.nodeType === 3
      ? { text: n.textContent }
      : (n.nodeType === 1 ? snapshot(n as Element) : { node: n.nodeType }))),
  };
};

const attach = (el: HTMLElement): void => { document.body.appendChild(el); };

afterEach(() => { document.body.innerHTML = ''; });

/** Rebind A->B in place must yield the same DOM and measurements as a fresh view of B. */
const expectRebindMatchesFresh = (a: PreparedLine, b: PreparedLine, tA: number, tB: number, env = envFor()): void => {
  const fresh = new LineView(b);
  fresh.update(tB, env, true);
  const reused = new LineView(a);
  reused.update(tA, env, true);
  expect(reused.shape).toBe(fresh.shape);
  expect(reused.rebind(b)).toBe(true);
  reused.update(tB, env, false); // applied reset: no force needed after rebind
  expect(reused.root.dataset.parId).toBe(b.event.id);
  expect(snapshot(reused.root)).toEqual(snapshot(fresh.root));
  expect(reused.measure({ width: 1280, height: 720 })).toEqual(fresh.measure({ width: 1280, height: 720 }));
  expect(reused.canRebind(a)).toBe(true);
  expect(reused.rebind(a)).toBe(true);
  reused.update(tA, env, false);
  const freshA = new LineView(a);
  freshA.update(tA, env, true);
  expect(snapshot(reused.root)).toEqual(snapshot(freshA.root));
  fresh.destroy();
  freshA.destroy();
  reused.destroy();
};

describe('LineView rebind (general line types)', () => {
  it('reuses DOM for plain text with position, 3D rotation, shear, clip, layer and id updates', () => {
    expectRebindMatchesFresh(line(0), line(1), 100, 250);
    // also check concrete updates on the same root node
    const view = new LineView(line(0));
    const root = view.root;
    view.update(0, envFor(), true);
    attach(root);
    expect(view.rebind(line(1))).toBe(true);
    view.update(0, envFor(), false);
    expect(root.isConnected).toBe(true);
    expect(root.dataset.parId).toBe('1');
    expect(root.style.zIndex).toBe('3');
    expect(root.querySelector<HTMLElement>('.par-layer')!.style.transform).toContain('rotateX(20deg)');
    expect(root.style.clipPath).toContain('M 50 60');
    view.destroy();
    expect(root.isConnected).toBe(false);
  });

  it('reuses DOM for plated lines (shadow/outline/fill), blur filters, defs and borderStyle branch changes', () => {
    expectRebindMatchesFresh(line(2), line(3), 500, 800);
    expectRebindMatchesFresh(line(18), line(19), 500, 800); // borderStyle 1 plated -> borderStyle 3 plated
    const view = new LineView(line(2));
    const root = view.root;
    view.update(0, envFor(), true);
    expect(root.querySelectorAll('svg defs filter').length).toBeGreaterThan(0);
    expect(root.querySelectorAll('.par-box').length).toBe(3);
    view.rebind(line(3));
    view.update(0, envFor(), true);
    // old filters were dropped with the cleared defs; only the new line's filters remain
    const fresh = new LineView(line(3));
    fresh.update(0, envFor(), true);
    expect(root.querySelectorAll('svg defs filter').length).toBe(fresh.root.querySelectorAll('svg defs filter').length);
    expect(root.querySelectorAll('.par-box').length).toBe(3);
    fresh.destroy();
    view.destroy();
  });

  it('reuses DOM for drawings (path/transform/size) and for karaoke kf overlays', () => {
    expectRebindMatchesFresh(line(4), line(5), 100, 600);
    expectRebindMatchesFresh(line(6), line(7), 150, 350);
    const drawing = new LineView(line(4));
    const path = drawing.root.querySelector('path')!;
    drawing.update(0, envFor(), true);
    const d0 = path.getAttribute('d');
    drawing.rebind(line(5));
    drawing.update(0, envFor(), true);
    expect(drawing.root.querySelector('path')).toBe(path);
    expect(path.getAttribute('d')).not.toBe(d0);
    expect(path.getAttribute('d')).toContain('M 10 10');
    drawing.destroy();

    const karaoke = new LineView(line(6));
    karaoke.update(150, envFor(), true);
    const spans = karaoke.root.querySelectorAll('.par-frag');
    karaoke.rebind(line(7));
    karaoke.update(350, envFor(), true);
    expect(karaoke.root.querySelectorAll('.par-frag')).toHaveLength(spans.length);
    const plainText = (e: Element): string => Array.from(e.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent ?? '').join('');
    expect(Array.from(karaoke.root.querySelectorAll('.par-frag')).map(plainText).join('')).toBe('DoRe');
    expect(Array.from(karaoke.root.querySelectorAll('.par-kf')).map((e) => e.textContent).join('')).toBe('DoRe');
    karaoke.destroy();
  });

  it('reuses DOM for vector clip wrappers, clip transitions, moves and fallback font runs', () => {
    expectRebindMatchesFresh(line(8), line(9), 100, 200);
    expectRebindMatchesFresh(line(10), line(11), 500, 900);
    expectRebindMatchesFresh(line(12), line(13), 250, 400);
    expectRebindMatchesFresh(line(14), line(15), 0, 0);
    expectRebindMatchesFresh(line(16), line(17), 0, 0);
    expectRebindMatchesFresh(line(20), line(21), 0, 0); // filter defs dropped when the new line has no filter
    const glow = new LineView(line(20));
    glow.update(0, envFor(), true);
    expect(glow.root.querySelectorAll('svg defs filter').length).toBeGreaterThan(0);
    glow.rebind(line(21));
    glow.update(0, envFor(), true);
    expect(glow.root.querySelectorAll('svg').length).toBe(0);
    glow.destroy();
    const vclip = new LineView(line(8));
    const wrap = vclip.root.querySelector('.par-vclip') as HTMLElement;
    vclip.update(0, envFor(), true);
    const css0 = wrap.style.clipPath;
    vclip.rebind(line(9));
    vclip.update(0, envFor(), true);
    expect(vclip.root.querySelector('.par-vclip')).toBe(wrap);
    expect(wrap.style.clipPath).not.toBe(css0);
    vclip.destroy();

    const fb = new LineView(line(14));
    fb.update(0, envFor(), true);
    expect(fb.root.querySelectorAll('.par-fb').length).toBeGreaterThan(0);
    fb.rebind(line(15));
    fb.update(0, envFor(), true);
    expect(fb.root.querySelectorAll('.par-fb').length).toBeGreaterThan(0);
    fb.rebind(line(0));
    fb.update(0, envFor(), true);
    expect(fb.root.querySelectorAll('.par-fb').length).toBe(0);
    expect(fb.root.textContent).toBe('Alpha');
    fb.destroy();
  });

  it('refuses a different structural shape without touching the current line', () => {
    const view = new LineView(line(0));
    view.update(0, envFor(), true);
    const before = snapshot(view.root);
    expect(view.rebind(line(2))).toBe(false); // plated vs single plate
    expect(view.rebind(line(4))).toBe(false); // drawing vs text
    expect(view.rebind(line(6))).toBe(false); // karaoke fragment count
    expect(view.line).toBe(line(0));
    expect(snapshot(view.root)).toEqual(before);
    expect(lineViewShape(line(0))).toBe(lineViewShape(line(1)));
    expect(lineViewShape(line(0))).not.toBe(lineViewShape(line(2)));
    view.destroy();
  });
});

describe('LineViewPool', () => {
  it('releases detached views and reuses them for the next line of the same shape', () => {
    const pool = new LineViewPool();
    const a = pool.acquire(line(2));
    const root = a.root;
    const layer = a.root.querySelector('.par-layer')!;
    a.update(0, envFor(), true);
    pool.release(a);
    expect(pool.size).toBe(1);
    const b = pool.acquire(line(3));
    expect(b).toBe(a);
    expect(b.root).toBe(root);
    expect(b.root.querySelector('.par-layer')).toBe(layer);
    expect(b.root.dataset.parId).toBe('3');
    expect(pool.size).toBe(0);
    b.update(0, envFor(), false);
    const fresh = new LineView(line(3));
    fresh.update(0, envFor(), true);
    expect(snapshot(b.root)).toEqual(snapshot(fresh.root));
    fresh.destroy();
    pool.release(b);
    pool.release(new LineView(line(0)));
    expect(pool.size).toBe(2);
    pool.clear();
    expect(pool.size).toBe(0);
  });

  it('keeps separate shapes apart and bounds idle views', () => {
    const pool = new LineViewPool(1);
    const textView = pool.acquire(line(0));
    pool.release(textView);
    const other = pool.acquire(line(2)); // plated shape: fresh, text stays pooled
    expect(other).not.toBe(textView);
    expect(pool.size).toBe(1);
    pool.release(other); // full: dropped
    expect(pool.size).toBe(1);
    const again = pool.acquire(line(1));
    expect(again).toBe(textView);
    pool.clear();
  });
});
