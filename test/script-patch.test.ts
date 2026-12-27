import { describe, expect, it } from 'vitest';

import { commonEdges, noteTextEdit, patchScript } from '../src/core/patch';
import { prepareLine } from '../src/anim/Prepared';
import { Timeline } from '../src/core/Timeline';
import { parseScript } from '../src/parser/ScriptParser';

const head = `[Script Info]\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 360\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
const line = (i: number, t = `line ${i}`) => `Dialogue: 0,0:00:0${i}.00,0:00:0${i + 1}.00,Default,,0,0,0,,{\\b1}${t}`;
const doc = (lines: string[]) => head + lines.join('\n') + '\n';
const plain = (s: ReturnType<typeof parseScript>) => s.events.map((e) => ({ ...e }));

describe('patchScript (an editor changing a few lines)', () => {
  const base = [line(0), line(1), 'Comment: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,note', line(2), line(3)];
  const prev = doc(base);
  const prevScript = parseScript(prev);
  it('changes only the edited line and equals a full parse', () => {
    const next = doc([line(0), line(1), base[2], line(2, 'changed {\\i1}text'), line(3)]);
    const r = patchScript(prev, prevScript, next)!;
    expect(r.added.map((e) => e.index)).toEqual([2]);
    expect(r.script.events[0]).toBe(prevScript.events[0]);
    expect(r.script.events[3]).toBe(prevScript.events[3]);
    expect(plain(r.script)).toEqual(plain(parseScript(next)));
  });
  it('a time edit is patched too', () => {
    const next = prev.replace('0:00:03.00,0:00:04.00', '0:00:03.50,0:00:05.00');
    expect(plain(patchScript(prev, prevScript, next)!.script)).toEqual(plain(parseScript(next)));
  });
  it('falls back (null) for added lines, a style change, a Comment turned Dialogue or a Format change', () => {
    expect(patchScript(prev, prevScript, doc([...base, line(4)]))).toBeNull();
    expect(patchScript(prev, prevScript, prev.replace('Arial,40', 'Arial,41'))).toBeNull();
    expect(patchScript(prev, prevScript, prev.replace('Comment: 0', 'Dialogue: 0'))).toBeNull();
    expect(patchScript(prev, prevScript, prev.replace('Format: Layer', 'Format:  Layer, Extra'))).toBeNull();
  });
  it('a line edited into an invalid one disappears, as in a full parse', () => {
    const next = prev.replace(line(1), 'Dialogue: broken');
    expect(plain(patchScript(prev, prevScript, next)!.script)).toEqual(plain(parseScript(next)));
  });
});


describe('commonEdges', () => {
  it('finds the common prefix and suffix across 64 KB pieces', () => {
    const base = 'abcdefghij'.repeat(30000);
    const next = base.slice(0, 150001) + 'XY' + base.slice(150003);
    expect(commonEdges(base, next)).toEqual([150001, base.length - 150003]);
    expect(commonEdges('same', 'same')).toEqual([4, 0]);
    expect(commonEdges('aaa', 'aaaa')).toEqual([3, 0]);
  });
});


describe('a text edit keeps the time order (Timeline.swapped)', () => {
  it('returns the replaced event at the same times and keeps the other prepared lines', () => {
    const head2 = head;
    const prev = doc([line(0), line(1), line(2)]);
    const s = parseScript(prev);
    const prep = (e: typeof s.events[number]) => prepareLine(e, s.styles, s.info);
    const tl = new Timeline(s.events.map(prep));
    const next = prev.replace('line 1', 'line one');
    const r = patchScript(prev, s, next)!;
    expect(r.swaps?.size).toBe(1);
    const t2 = tl.swapped(r.swaps!, (e) => prepareLine(e, r.script.styles, r.script.info));
    expect(t2.visibleAt(1500).map((l) => l.event.text)).toEqual(['{\\b1}line one']);
    expect(t2.visibleAt(500)[0]).toBe(tl.visibleAt(500)[0]);
    expect(head2).toBeTruthy();
  });
  it('a time edit gives no swaps (the order is rebuilt)', () => {
    const prev = doc([line(0), line(1)]);
    const s = parseScript(prev);
    expect(patchScript(prev, s, prev.replace('0:00:01.00,0:00:02.00', '0:00:01.50,0:00:02.00'))!.swaps).toBeNull();
  });
});


describe('noteTextEdit', () => {
  it('gives the edges of that exact pair without comparing, and nothing else', () => {
    const a = 'x'.repeat(10) + 'abc' + 'y'.repeat(10);
    const b = 'x'.repeat(10) + 'abcd' + 'y'.repeat(10);
    noteTextEdit(a, b, 5, 5);
    expect(commonEdges(a, b)).toEqual([5, 5]);
    expect(commonEdges(a, a + 'z')).toEqual([a.length, 0]);
    noteTextEdit(a, b, 20, 20);
    expect(commonEdges(a, b)).toEqual([13, 10]);
  });
});
