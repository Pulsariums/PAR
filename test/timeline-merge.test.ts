// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { prepareLine, type PreparedLine } from '../src/anim/Prepared';
import { Timeline } from '../src/core/Timeline';
import { msOf } from '../src/core/time';
import { parseScript } from '../src/parser/ScriptParser';
import type { AssEvent } from '../src/types/script';

const HEAD = '[Script Info]\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 360\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
const time = (cs: number): string => {
  const h = Math.floor(cs / 360000);
  const m = Math.floor(cs / 6000) % 60;
  const s = Math.floor(cs / 100) % 60;
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
};

const script = (() => {
  const lines: string[] = [];
  for (let i = 0; i < 400; i++) {
    const startCs = (i * 137) % 10000;
    const durCs = 50 + ((i * 29) % 500);
    lines.push(`Dialogue: ${i % 4},${time(startCs)},${time(startCs + durCs)},Default,,0,0,0,,{\\an5}ev ${i}`);
    if (i === 150) lines.push(`Dialogue: 2,${time(500)},${time(10000)},Default,,0,0,0,,long sign`);
  }
  return parseScript(HEAD + lines.join('\n') + '\n');
})();

const prep = (e: AssEvent): PreparedLine => prepareLine(e, script.styles, script.info);

const indicesAt = (tl: Timeline, t: number): number[] => tl.visibleAt(t).map((l) => l.event.index);

describe('Timeline incremental merge (window updates)', () => {
  it('matches a full rebuild after adds and removals, including long events and sorted all/prepared queries', () => {
    const inc = new Timeline([]);
    const current = new Map<number, AssEvent>();
    const times = [0, 100, 500, 1000, 2000, 5000, 10_000, 25_000, 50_000, 80_000, 105_000];
    const compare = (): void => {
      const evs = [...current.values()];
      const full = new Timeline(evs.map(prep));
      expect(inc.size).toBe(evs.length);
      expect(inc.all.map((l) => l.event.index)).toEqual(full.all.map((l) => l.event.index));
      for (const t of times) {
        expect(indicesAt(inc, t), `t=${t}`).toEqual(indicesAt(full, t));
        expect(inc.visibleAt(t).map((l) => l.event.index)).toEqual(indicesAt(full, t));
      }
      expect(inc.startCount(0, 100_000)).toBe(full.startCount(0, 100_000));
      expect(inc.startingIn(0, 20_000).map((l) => l.event.index)).toEqual(full.startingIn(0, 20_000).map((l) => l.event.index));
    };

    const addRange = (from: number, to: number): AssEvent[] => {
      const out: AssEvent[] = [];
      for (let i = from; i < to && i < script.events.length; i++) { out.push(script.events[i]); current.set(script.events[i].index, script.events[i]); }
      return out;
    };
    const removeRange = (from: number, to: number): number[] => {
      const out: number[] = [];
      for (let i = from; i < to && i < script.events.length; i++) {
        const k = script.events[i].index;
        if (current.delete(k)) out.push(k);
      }
      return out;
    };

    inc.merge(addRange(0, 100), [], prep, { focusMs: 5000, syncLimit: 32 });
    compare();
    inc.merge(addRange(100, 220), removeRange(10, 60), prep, { focusMs: 15000, syncLimit: 32 });
    compare();
    inc.merge(addRange(220, 320), removeRange(120, 180), prep, { focusMs: 40000, syncLimit: 64 });
    compare();
    // The long event (index 400, > 60 s) plus events that stand before it in file order but start later.
    inc.merge(addRange(320, script.events.length), removeRange(0, 20), prep, { focusMs: 60_000, syncLimit: 16 });
    compare();
    // Empty the window, then re-add a slice (seek away and back).
    const allRemoved = removeRange(0, script.events.length);
    expect(allRemoved.length).toBeGreaterThan(0);
    inc.merge([], allRemoved, prep, { focusMs: 0 });
    compare();
    expect(inc.size).toBe(0);
    inc.merge(addRange(40, 140), [], prep, { focusMs: 20_000 });
    compare();
    expect(inc.size).toBe(100);
  });

  it('prepares only a bounded slice synchronously; visibleAt prepares only the visible lines lazily', () => {
    const lines: string[] = [];
    for (let i = 0; i < 1000; i++) lines.push(`Dialogue: 0,${time(i * 10)},${time(i * 10 + 8)},Default,,0,0,0,,{\\an5}line ${i}`);
    const sc = parseScript(HEAD + lines.join('\n') + '\n');
    let calls = 0;
    const counted = (e: AssEvent): PreparedLine => { calls++; return prepareLine(e, sc.styles, sc.info); };

    const tl = new Timeline([]);
    const fresh = tl.merge(sc.events, [], counted, { focusMs: 50_000, syncLimit: 128 });
    expect(calls).toBe(128);
    expect(fresh.length).toBe(128);
    expect(tl.size).toBe(1000);
    expect(fresh.some((l) => Math.abs(msOf(l.event.start) - 50_000) <= 2000)).toBe(true);

    calls = 0;
    const at80 = tl.visibleAt(80_000);
    expect(at80.map((l) => l.event.index)).toEqual([800]);
    expect(calls).toBe(1);
    tl.visibleAt(80_000);
    expect(calls).toBe(1);

    const full = new Timeline(sc.events.map(prep));
    expect(tl.visibleAt(80_000).map((l) => l.event.index)).toEqual(full.visibleAt(80_000).map((l) => l.event.index));
    expect(tl.visibleAt(50_000).map((l) => l.event.index)).toEqual(full.visibleAt(50_000).map((l) => l.event.index));
  });
});
