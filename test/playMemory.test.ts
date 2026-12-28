import { describe, expect, it } from 'vitest';

import { evalStates, prepareLine, type PreparedLine } from '../src/anim/Prepared';
import { cachedStates, resetStates } from '../src/canvas/states';
import { Timeline } from '../src/core/Timeline';
import { FontLookups } from '../src/fonts/lookups';
import type { Resolved } from '../src/fonts/resolver';
import { parseScript } from '../src/parser/ScriptParser';

const HEAD = '[Script Info]\nPlayResX: 640\nPlayResY: 360\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,10,10,10,1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
const ts = (ms: number): string => { const s = ms / 1000; return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`; };

describe('playing a long lazy script keeps memory bounded', () => {
  // 9000 one-frame lines, one every 40 ms (a frame-by-frame ending): 360 s of script.
  const sc = parseScript(HEAD + Array.from({ length: 9000 }, (_, i) => `Dialogue: 0,${ts(i * 40)},${ts(i * 40 + 40)},Default,,0,0,0,,{\\fad(10,10)}x${i}\n`).join(''));
  const prepared = new Set<PreparedLine>();
  const tl = Timeline.lazy(sc.events, (e) => { const l = prepareLine(e, sc.styles, sc.info); prepared.add(l); return l; });

  it('lets go of lines far behind the playhead and prepares them again on the way back', () => {
    for (let t = 0; t < 360_000; t += 40) tl.visibleAt(t);
    const held = tl.preparedLines().length;
    expect(held, String(held)).toBeLessThan(4096 + 1000);
    expect(held).toBeLessThan(9000 * 0.6);
    expect(held).toBeGreaterThan(0);
    const before = prepared.size;
    const back = tl.visibleAt(20);
    expect(back.map((l) => l.event.index)).toEqual([0]);
    expect(prepared.size).toBe(before + 1);
    expect(back[0].event.fragments.length).toBeGreaterThan(0);
  });

  it('keeps the lines the planner asked about ahead of the playhead', () => {
    const t2 = Timeline.lazy(sc.events, (e) => prepareLine(e, sc.styles, sc.info));
    const ahead = t2.startingIn(100_000, 140_000);
    for (let t = 0; t < 99_000; t += 40) t2.visibleAt(t);
    const again = t2.startingIn(100_000, 140_000);
    expect(again.every((l, i) => l === ahead[i])).toBe(true);
  });
});

describe('state cache number keys', () => {
  it('give the same states as the evaluation, per time and per line', () => {
    const s2 = parseScript(HEAD + 'Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\t(0,1000,\\fs40)}a\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,b\n');
    const [a, b] = s2.events.map((e) => prepareLine(e, s2.styles, s2.info));
    resetStates();
    for (const t of [0, 1, 500, 999, 4_194_302, 4_194_303, 9_000_000]) {
      expect(cachedStates(a, t, s2.styles)).toEqual(evalStates(a, t, s2.styles));
      expect(cachedStates(a, t, s2.styles)).toBe(cachedStates(a, t, s2.styles));
    }
    expect(cachedStates(a, 0, s2.styles)).not.toBe(cachedStates(a, 500, s2.styles));
    expect(cachedStates(b, 0, s2.styles)).toBe(cachedStates(b, 700, s2.styles));
  });
});

describe('font lookups', () => {
  const r = (family: string): Resolved => ({ family } as Resolved);
  it('keep faces and fallbacks apart by every part of the key', () => {
    const f = new FontLookups();
    f.setFace('A', 0, false, r('a0'));
    f.setFace('A', 1, false, r('a1'));
    f.setFace('A', 0, true, r('a0i'));
    f.setFace('A', 2.5, false, r('odd'));
    expect([f.getFace('A', 0, false)?.family, f.getFace('A', 1, false)?.family, f.getFace('A', 0, true)?.family, f.getFace('A', 2.5, false)?.family]).toEqual(['a0', 'a1', 'a0i', 'odd']);
    expect(f.getFace('B', 0, false)).toBeUndefined();
    f.setFallback('x', 0x6d99, 0, false, null);
    f.setFallback('x', 0x6d99, 0, true, r('jp'));
    expect(f.getFallback('x', 0x6d99, 0, false)).toBeNull();
    expect(f.getFallback('x', 0x6d99, 0, true)?.family).toBe('jp');
    expect(f.getFallback('x', 0x41, 0, false)).toBeUndefined();
    f.clear();
    expect(f.getFace('A', 0, false)).toBeUndefined();
  });
});
