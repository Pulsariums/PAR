// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { AssIndex, indexAss } from '../src/format';
import { parseScript } from '../src/parser/ScriptParser';

vi.setConfig({ testTimeout: 60_000 });

const STYLE = 'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1';
const HEAD = `[Script Info]\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 360\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n${STYLE}\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
const HEAD_CUSTOM = `[Script Info]\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 360\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n${STYLE}\n[Events]\nFormat: Layer, End, Start, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;

const time = (ms: number): string => {
  const cs = Math.max(0, Math.round(ms / 10));
  const h = Math.floor(cs / 360000);
  const m = Math.floor(cs / 6000) % 60;
  const s = Math.floor(cs / 100) % 60;
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
};
const expected = (text: string, t0: number, t1: number) =>
  parseScript(text).events.filter((e) => e.start < t1 && e.end > t0).sort((a, b) => a.index - b.index);

interface Counts { slices: number; bytes: number }
const counting = (bytes: Uint8Array, c: Counts): Blob => ({
  size: bytes.length,
  slice: (a = 0, b = bytes.length) => ({
    arrayBuffer: async () => {
      const part = bytes.slice(Math.max(0, a), Math.min(bytes.length, b));
      c.slices++;
      c.bytes += part.length;
      return part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength);
    },
  }),
}) as unknown as Blob;

/** 100 tracks, each a serialized 25-frame loop of 40 ms lines: every window touches every run. */
const trackSerialized = (): string => {
  let out = HEAD;
  for (let tr = 0; tr < 100; tr++) {
    for (let j = 0; j < 25; j++) out += `Dialogue: 0,${time(j * 40)},${time((j + 1) * 40)},Default,,0,0,0,,{\\pos(${10 + (tr % 50)},${20 + (tr % 7)})}Track ${tr}_${j}\n`;
  }
  return out;
};

describe('AssIndex micro-index (dense runs)', () => {
  it('track-serialized fixture equals the full parse slice and reads only selected byte spans', async () => {
    const text = trackSerialized();
    const bytes = new TextEncoder().encode(text);
    const ix = await indexAss(new Blob([bytes]), { rangeBytes: 8 * 1024 });
    expect(ix.ranges.length).toBeGreaterThan(5);
    expect(ix.data.micro!.filter(Boolean).length).toBeGreaterThan(0);

    const counts: Counts = { slices: 0, bytes: 0 };
    const counted = new AssIndex(ix.data, counting(bytes, counts));
    const wins: Array<[number, number]> = [[0, 0.04], [0.04, 0.08], [0.02, 0.1], [0.5, 0.52], [0, 2], [-1, 2], [1, 5]];
    for (const [a, b] of wins) {
      counts.slices = 0; counts.bytes = 0;
      const got = await counted.readWindow(a, b);
      expect(got, `${a}-${b}`).toEqual(expected(text, a, b));
      if (a === 0.04) {
        expect(got.length).toBe(100);
        expect(counts.slices).toBeLessThanOrEqual(100);
        expect(counts.bytes).toBeLessThan(bytes.length / 4);
      }
    }
    counts.slices = 0; counts.bytes = 0;
    expect(await counted.readWindow(0, 2)).toEqual(expected(text, 0, 2));
    expect(counts.slices).toBeLessThanOrEqual(ix.ranges.length);
  });

  it('readWindowLines/readWindowText use the same selection path', async () => {
    const text = trackSerialized();
    const ix = await indexAss(new Blob([text]), { rangeBytes: 8 * 1024 });
    const lines = await ix.readWindowLines(0.04, 0.08);
    const ev = await ix.readWindow(0.04, 0.08);
    expect(lines.map((l) => l.ordinal)).toEqual(ev.map((e) => e.index));
    expect(lines).toHaveLength(100);
    expect(lines[0].line.startsWith('Dialogue: 0,0:00:00.04')).toBe(true);
    const doc = await ix.readWindowText(0.04, 0.08);
    const reparsed = parseScript(doc).events;
    expect(reparsed.map((e) => [e.start, e.end, e.text])).toEqual(ev.map((e) => [e.start, e.end, e.text]));
  });

  it('handles BOM, CRLF, multibyte UTF-8, comments, custom Format, unsorted times and malformed lines', async () => {
    const rows: string[] = [];
    let ordinal = 0;
    for (let tr = 0; tr < 20; tr++) {
      for (let j = 0; j < 12; j++) {
        if ((ordinal + tr * 12) % 10 === 0) rows.push(`Comment: 0,${time(600)},${time(0)},Default,,0,0,0,,ignore`);
        const start = j * 50;
        const body = tr === 3 && j === 4 ? '{\\pos(5,5)}Long sign İğişçöü 日本語😀' : `İğişçöü 日本語😀 T${tr}_${j}`;
        const end = tr === 3 && j === 4 ? 5000 : start + 50;
        rows.push(`Dialogue: 0,${time(end)},${time(start)},Default,,0,0,0,,${body}`);
        if (ordinal === 97) rows.push(`Dialogue: 0,bad,${time(0)},Default,,0,0,0,,malformed one`);
        if (ordinal === 141) rows.push(`Dialogue: broken`);
        ordinal++;
      }
    }
    rows.push(`Dialogue: 0,${time(700)},${time(650)},Default,,0,0,0,,last without newline`);
    const text = `\uFEFF${HEAD_CUSTOM}${rows.join('\r\n')}`;
    const bytes = new TextEncoder().encode(text);
    expect(bytes[0]).toBe(0xef);
    const ix = await indexAss(new Blob([bytes]), { rangeBytes: 4 * 1024 });
    expect(ix.data.micro!.filter(Boolean).length).toBeGreaterThan(0);
    const wins: Array<[number, number]> = [[0, 0.05], [0.04, 0.1], [0, 5], [1.2, 1.3], [-1, 10], [0.65, 0.7], [5, 9]];
    for (const [a, b] of wins) expect(await ix.readWindow(a, b), `${a}-${b}`).toEqual(expected(text, a, b));
    const lines = await ix.readWindowLines(0.65, 0.7);
    const evs = expected(text, 0.65, 0.7);
    expect(lines.map((l) => l.ordinal)).toEqual(evs.map((e) => e.index));
    expect(lines.every((l) => l.line.includes('Dialogue:'))).toBe(true);
  });

  it('falls back safely when the micro budget is exhausted (all or partial)', async () => {
    const text = trackSerialized();
    const bytes = new TextEncoder().encode(text);
    for (const microBudgetBytes of [0, 20_000]) {
      const ix = await indexAss(new Blob([bytes]), { rangeBytes: 8 * 1024, microBudgetBytes });
      if (microBudgetBytes === 0) expect(ix.data.micro!.every((m) => !m)).toBe(true);
      else {
        expect(ix.data.micro!.some(Boolean)).toBe(true);
        expect(ix.data.micro!.some((m) => !m)).toBe(true);
      }
      const counts: Counts = { slices: 0, bytes: 0 };
      const counted = new AssIndex(ix.data, counting(bytes, counts));
      expect(await counted.readWindow(0.04, 0.08)).toEqual(expected(text, 0.04, 0.08));
      expect(await counted.readWindow(0.2, 0.3)).toEqual(expected(text, 0.2, 0.3));
    }
  });
});

/** Synthetic families that exercise every layout: sparse, mixed density, interleaved, giant event, tiny file, long file. */
describe('AssIndex window contract across layouts and range sizes', () => {
  const families: Record<string, () => string> = {
    sparse: () => {
      let out = HEAD;
      for (let i = 0; i < 200; i++) out += `Dialogue: 0,${time(i * 1000)},${time(i * 1000 + 800)},Default,,0,0,0,,sparse ${i}\n`;
      return out;
    },
    mixed: () => {
      const lines: string[] = [];
      for (let i = 0; i < 150; i++) lines.push(`Dialogue: 0,${time(i * 2)},${time(i * 2 + 3)},Default,,0,0,0,,burst A${i}`);
      for (let i = 0; i < 20; i++) lines.push(`Dialogue: 0,${time(2000 + i * 500)},${time(2000 + i * 500 + 400)},Default,,0,0,0,,mid ${i}`);
      for (let i = 0; i < 150; i++) lines.push(`Dialogue: 0,${time(15000 + i * 2)},${time(15000 + i * 2 + 3)},Default,,0,0,0,,burst B${i}`);
      for (let i = lines.length - 1; i > 0; i -= 7) { const j = (i * 37) % (i + 1); [lines[i], lines[j]] = [lines[j], lines[i]]; }
      return HEAD + lines.join('\n') + '\n';
    },
    interleaved: () => {
      let out = HEAD;
      for (let j = 0; j < 20; j++) for (let tr = 0; tr < 50; tr++) out += `Dialogue: 0,${time(j * 40)},${time((j + 1) * 40)},Default,,0,0,0,,{\\an5}I${tr}_${j}\n`;
      return out;
    },
    giant: () => {
      let out = HEAD;
      out += `Dialogue: 0,${time(0)},${time(120000)},Default,,0,0,0,,${'G'.repeat(60000)}\n`;
      for (let i = 0; i < 300; i++) out += `Dialogue: 0,${time(i * 100)},${time(i * 100 + 90)},Default,,0,0,0,,small ${i}\n`;
      return out;
    },
    tiny: () => HEAD + `Dialogue: 0,${time(0)},${time(1000)},Default,,0,0,0,,only\n`,
    long: () => {
      let out = HEAD;
      for (let i = 0; i < 3000; i++) out += `Dialogue: ${i % 3},${time(i * 20)},${time(i * 20 + 35)},Default,,0,0,0,,L${i}\n`;
      return out;
    },
  };
  for (const [name, make] of Object.entries(families)) {
    for (const rangeBytes of [4 * 1024, 32 * 1024]) {
      it(`${name} @ ${rangeBytes}`, async () => {
        const text = make();
        const ix = await indexAss(new Blob([text]), { rangeBytes });
        const dur = parseScript(text).events.reduce((m, e) => Math.max(m, e.end), 0);
        const wins: Array<[number, number]> = [[0, 0.01], [0, dur + 5], [-2, 2], [dur * 0.33, dur * 0.33 + 0.12], [dur * 0.7, dur * 0.7 + 3], [0, 0]];
        for (const [a, b] of wins) expect(await ix.readWindow(a, b), `${a}-${b}`).toEqual(expected(text, a, b));
      });
    }
  }
});
