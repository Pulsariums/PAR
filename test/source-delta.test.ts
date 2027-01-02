// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { bakePar, encodeXpar } from '../src/format';
import { msOf } from '../src/core/time';
import { attachSourceHost, fromAssFile, fromAssText, fromPar, fromXpar, openSource, openSourceInWorker, type SubtitleSource } from '../src/source';
import type { FromWorker, ToWorker } from '../src/source/protocol';

import { SMALL, te } from './format-helpers';

const HEAD = '[Script Info]\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 360\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
const ASS = HEAD
  + 'Dialogue: 0,0:00:01.00,0:00:20.00,Default,,0,0,0,,long one\n'
  + 'Dialogue: 0,0:00:00.50,0:00:01.50,Default,,0,0,0,,early\n'
  + 'Dialogue: 0,0:00:06.00,0:00:07.00,Default,,0,0,0,,delta new\n';
const VTT = 'WEBVTT\n\n00:00:01.000 --> 00:00:20.000\nlong one\n\n00:00:00.500 --> 00:00:01.500\nearly\n\n00:00:06.000 --> 00:00:07.000\ndelta new\n';
const SRT = '1\n00:00:01,000 --> 00:00:20,000\nlong one\n\n2\n00:00:00,500 --> 00:00:01,500\nearly\n\n3\n00:00:06,000 --> 00:00:07,000\ndelta new\n';
const TTML = '<?xml version="1.0" encoding="utf-8"?>\n<tt xmlns="http://www.w3.org/ns/ttml"><body><div>'
  + '<p begin="00:00:01.000" end="00:00:20.000">long one</p>'
  + '<p begin="00:00:00.500" end="00:00:01.500">early</p>'
  + '<p begin="00:00:06.000" end="00:00:07.000">delta new</p>'
  + '</div></body></tt>';

const check = async (s: SubtitleSource): Promise<void> => {
  const full = await s.readWindow(0, 10);
  expect(full.some((e) => e.text === 'long one')).toBe(true);
  const delta = await s.readWindow(0, 10, undefined, { minStartMs: 5000 });
  expect(delta).toEqual(full.filter((e) => msOf(e.start) >= 5000));
  expect(delta.length).toBe(1);
};

describe('every SubtitleSource keeps the delta (minStartMs) contract', () => {
  it('text, file, xpar, par, vtt, srt, ttml', async () => {
    await check(fromAssText(ASS));
    await check(await fromAssFile(new Blob([ASS]), { rangeBytes: 1024 }));
    await check(await fromXpar(await encodeXpar(te.encode(ASS), SMALL)));
    const par = (await bakePar(te.encode(ASS), { fps: 24 }, SMALL)).bytes;
    await check(await fromPar(par));
    await check(await openSource(new Blob([VTT])));
    await check(await openSource(new Blob([SRT])));
    await check(await openSource(new Blob([TTML])));
  });

  it('worker protocol passes minStartMs and filters before posting events', async () => {
    const fakeWorker = (): Worker => {
      const toMain: Array<(e: { data: unknown }) => void> = [];
      const toHost: Array<(e: { data: ToWorker }) => void> = [];
      attachSourceHost({
        postMessage: (m: FromWorker) => queueMicrotask(() => toMain.forEach((f) => f({ data: structuredClone(m) }))),
        addEventListener: (_t, fn) => { toHost.push(fn); },
      });
      return {
        postMessage: (m: ToWorker) => queueMicrotask(() => toHost.forEach((f) => f({ data: m }))),
        addEventListener: (t: string, fn: (e: { data: unknown }) => void) => { if (t === 'message') toMain.push(fn); },
        terminate: () => undefined,
      } as unknown as Worker;
    };
    const s = await openSourceInWorker(new Blob([ASS]), { worker: fakeWorker });
    const full = await s.readWindow(0, 10);
    const delta = await s.readWindow(0, 10, undefined, { minStartMs: 5000 });
    expect(delta).toEqual(full.filter((e) => msOf(e.start) >= 5000));
    expect(delta.map((e) => e.text)).toEqual(['delta new']);
    s.close?.();
  });
});
