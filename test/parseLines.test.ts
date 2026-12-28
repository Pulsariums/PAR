import { describe, expect, it } from 'vitest';

import { extractEmbeddedFiles } from '../src/fonts/uudecode';
import { parseScript } from '../src/parser/ScriptParser';

const script = (nl: string) => [
  '\ufeff[Script Info]', 'PlayResX: 1280', 'PlayResY: 720', '', '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,Arial,40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1',
  '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,first line, with comma',
  'Dialogue: 0,0:00:02.00,0:00:03.00,Default,,0,0,0,,second\rhalf', 'Comment: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,c', '',
].join(nl);

describe('parseScript from lines (a line document, never joined)', () => {
  for (const nl of ['\n', '\r\n']) {
    it(`equals parsing the joined text (${nl.length === 1 ? 'LF' : 'CRLF'})`, () => {
      const text = script(nl);
      expect(parseScript(text.split('\n'))).toEqual(parseScript(text));
      const noEnd = text.slice(0, -nl.length) + '\r';
      expect(parseScript(noEnd.split('\n'))).toEqual(parseScript(noEnd));
    });
  }
  it('reads embedded fonts from lines', () => {
    const text = '[Script Info]\r\n\r\n[Fonts]\r\nfontname: a.ttf\r\n!!!!\r\n';
    expect(extractEmbeddedFiles(text.split('\n'))).toEqual(extractEmbeddedFiles(text));
  });
});
