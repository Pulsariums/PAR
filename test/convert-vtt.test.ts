import { describe, expect, it } from 'vitest';

import { parseTtml } from '../src/format/ttml';
import { parseVtt } from '../src/format/vtt';
import { eventsToAss } from '../site/src/convert/assText';

const VTT = `WEBVTT

00:01.000 --> 00:03.500
Hello

00:04.000 --> 00:06.250
World
`;

const TTML = `<tt xmlns="http://www.w3.org/ns/ttml"><body><div>
<p begin="1s" end="2s">A</p>
<p begin="3s" dur="1s">B</p>
</div></body></tt>`;

const dialogues = (ass: string): string[] => ass.split('\n').filter((l) => l.startsWith('Dialogue: '));

describe('converter: WebVTT / SRT / TTML -> ASS', () => {
  it('writes VTT cues as ASS dialogue lines with the right times', () => {
    const ass = eventsToAss(parseVtt(VTT));
    const lines = dialogues(ass);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('Dialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,Hello');
    expect(lines[1]).toBe('Dialogue: 0,0:00:04.00,0:00:06.25,Default,,0,0,0,,World');
    expect(ass).toContain('[V4+ Styles]');
    expect(ass).toContain('Style: Default,');
  });

  it('writes TTML cues (frame-free offsets) as ASS', () => {
    const lines = dialogues(eventsToAss(parseTtml(TTML)));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,A');
    expect(lines[1]).toBe('Dialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,B');
  });
});
