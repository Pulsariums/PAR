import { describe, expect, it } from 'vitest';

import { sniff } from '../src/format/open';
import { parseVtt } from '../src/format/vtt';
import { openSource } from '../src/source/open';

const PLAIN = `WEBVTT

NOTE this block is skipped

00:01.000 --> 00:03.500
Hello <b>world</b> &amp; friends
second <i>line</i>
`;

const WITH_SETTINGS = `WEBVTT
Kind: captions

00:00:05.000 --> 00:00:07.000 align:center line:90%
Top line

00:00:08.000 --> 00:00:09.000 position:10% size:50%
Bottom line
`;

const SRT = `1
00:00:01,000 --> 00:00:02,500
SRT <u>text</u>

2
00:00:03,000 --> 00:00:04,000
Second cue
`;

describe('parseVtt', () => {
  it('parses a plain WEBVTT file: timestamps, markup, entities, line breaks', () => {
    const events = parseVtt(PLAIN);
    expect(events).toHaveLength(1);
    const ev = events[0]!;
    expect(ev.start).toBe(1);
    expect(ev.end).toBe(3.5);
    expect(ev.style).toBe('Default');
    expect(ev.id).toBe('0');
    expect(ev.text).toBe('Hello {\\b1}world{\\b0} & friends\\Nsecond {\\i1}line{\\i0}');
    // The ASS text is parsed into fragments so the renderer needs no second pass.
    expect(ev.fragments.map((f) => f.text).join('')).toBe('Hello world & friends\nsecond line');
  });

  it('keeps align and line cue settings', () => {
    const events = parseVtt(WITH_SETTINGS);
    expect(events).toHaveLength(2);
    expect(events[0]!.cue).toEqual({ align: 'center', line: '90%' });
    expect(events[0]!.text).toBe('Top line');
    expect(events[1]!.cue).toEqual({ position: '10%', size: '50%' });
    expect(events[1]!.start).toBe(8);
    expect(events[1]!.end).toBe(9);
  });

  it('reads SRT (comma decimals) with the same parser', () => {
    const events = parseVtt(SRT);
    expect(events).toHaveLength(2);
    expect(events[0]!.start).toBe(1);
    expect(events[0]!.end).toBe(2.5);
    expect(events[0]!.text).toBe('SRT {\\u1}text{\\u0}');
    expect(events[1]!.start).toBe(3);
    expect(events[1]!.end).toBe(4);
    expect(events[1]!.text).toBe('Second cue');
  });

  it('is sniffed as vtt / srt', () => {
    const te = new TextEncoder();
    expect(sniff(te.encode(PLAIN)).kind).toBe('vtt');
    expect(sniff(te.encode(SRT)).kind).toBe('srt');
  });

  it('opens a Blob through openSource', async () => {
    const vtt = await openSource(new Blob([PLAIN]));
    expect(vtt.kind).toBe('vtt');
    expect(vtt.eventCount).toBe(1);
    expect(vtt.duration).toBe(3.5);
    expect(vtt.script.info.playResY).toBe(1080);
    expect(vtt.script.styles.get('Default')?.fontSize).toBe(64);
    expect(await vtt.readWindow(0, 2)).toHaveLength(1);
    expect((await openSource(new Blob([SRT]))).kind).toBe('srt');
  });
});
