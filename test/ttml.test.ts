import { describe, expect, it } from 'vitest';

import { sniff } from '../src/format/open';
import { parseTtml } from '../src/format/ttml';
import { openSource } from '../src/source/open';

const PLAIN = `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns="http://www.w3.org/ns/ttml">
  <body>
    <div>
      <p begin="00:00:01.000" end="00:00:03.000">Hello<br/>World</p>
      <p begin="4s" dur="2.5s">Second line</p>
    </div>
  </body>
</tt>
`;

const STYLED = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ttp:frameRate="25">
  <head>
    <styling>
      <style xml:id="base" tts:color="#FF0000" tts:fontFamily="Arial"/>
      <style xml:id="hl" tts:color="#00FF00"/>
    </styling>
  </head>
  <body>
    <div>
      <p begin="00:00:01:12" dur="00:00:02:00" style="base" tts:textAlign="center">Red <span style="hl">green</span> tail</p>
    </div>
  </body>
</tt>
`;

const REGION = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling">
  <head>
    <styling>
      <style xml:id="alt" tts:fontSize="85%" tts:fontWeight="bold" tts:color="#FFFFFF" tts:textOutline="#003366 4px 0px"/>
    </styling>
    <layout>
      <region xml:id="r" tts:origin="5% 88%" tts:extent="90% 11%" tts:displayAlign="after" style="alt"/>
    </layout>
  </head>
  <body region="r" style="alt"><div><p begin="1s" end="2s">Hi</p></div></body>
</tt>
`;

describe('parseTtml', () => {
  it('parses p timing (end and begin+dur) and flattens spans/br', () => {
    const events = parseTtml(PLAIN);
    expect(events).toHaveLength(2);
    expect(events[0]!.start).toBe(1);
    expect(events[0]!.end).toBe(3);
    expect(events[0]!.style).toBe('Default');
    expect(events[0]!.text).toBe('Hello\\NWorld');
    expect(events[1]!.start).toBe(4);
    expect(events[1]!.end).toBe(6.5);
    expect(events[1]!.text).toBe('Second line');
    expect(events[0]!.fragments.map((f) => f.text).join('')).toBe('Hello\nWorld');
  });

  it('reads tts:color / style references / frame time / textAlign', () => {
    const events = parseTtml(STYLED);
    expect(events).toHaveLength(1);
    const ev = events[0]!;
    expect(ev.start).toBeCloseTo(1.48, 6);
    expect(ev.end).toBeCloseTo(3.48, 6);
    expect(ev.cue).toEqual({ align: 'center' });
    expect(ev.text).toBe('{\\an2}{\\c&H0000FF&\\fnArial}Red {\\c&H00FF00&}green{\\c&H0000FF&} tail{\\c\\fn}');
  });

  it('applies a body style, percent size, outline and region position', () => {
    const [ev] = parseTtml(REGION);
    expect(ev!.text).toContain('\\bord4');
    expect(ev!.text).toContain('\\3c&H663300&');
    expect(ev!.text).toContain('\\fs54');
    expect(ev!.text).toContain('\\b1');
    expect(ev!.text).toContain('\\an2\\pos(960,1069)');
    expect(ev!.cue).toMatchObject({ displayAlign: 'after', origin: '5% 88%' });
  });

  it('is sniffed as ttml', () => {
    expect(sniff(new TextEncoder().encode(PLAIN)).kind).toBe('ttml');
    expect(sniff(new TextEncoder().encode(STYLED)).kind).toBe('ttml');
  });

  it('opens a Blob through openSource', async () => {
    const src = await openSource(new Blob([PLAIN]));
    expect(src.kind).toBe('ttml');
    expect(src.eventCount).toBe(2);
    expect(src.duration).toBe(6.5);
  });

  it('parses TTML without DOMParser (source Worker fallback)', () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
    Reflect.deleteProperty(globalThis, 'DOMParser');
    expect((globalThis as { DOMParser?: unknown }).DOMParser).toBeUndefined();
    try {
      const plain = parseTtml(PLAIN);
      expect(plain).toHaveLength(2);
      expect(plain[0]!.text).toBe('Hello\\NWorld');
      expect(plain[1]!.end).toBe(6.5);
      const styled = parseTtml(STYLED);
      expect(styled).toHaveLength(1);
      expect(styled[0]!.cue).toEqual({ align: 'center' });
      expect(styled[0]!.text).toBe('{\\an2}{\\c&H0000FF&\\fnArial}Red {\\c&H00FF00&}green{\\c&H0000FF&} tail{\\c\\fn}');
    } finally {
      if (saved !== undefined) Object.defineProperty(globalThis, 'DOMParser', saved);
    }
  });
});
