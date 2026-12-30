import { describe, expect, it } from 'vitest';

import { evalStates, firstStateInto, prepareLine } from '../src/anim/Prepared';
import { copyState, stateFromStyle } from '../src/anim/State';
import { parseScript } from '../src/parser/ScriptParser';
import type { AssStyle } from '../src/types/script';

const HEAD = '[Script Info]\nPlayResX: 640\nPlayResY: 360\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,10,10,10,1\nStyle: Alt,Verdana,32,&H0000FF00,&H000000FF,&H00FF0000,&H00000000,1,0,0,0,120,90,2,0,1,3,1,2,10,10,10,1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';

const TEXTS = [
  '{\\fs30\\c&H00FF00&\\t(0,1000,\\c&HFF0000&\\fs50)}x',
  '{\\t(\\frz90)\\fs40\\bord2}x',
  '{\\fs10\\fs+5\\t(200,800,2,\\fscx200\\1a&H80&)\\blur3\\t(\\blur0)}x',
  '{\\rAlt\\t(\\fs10)\\r\\c&H123456&}x',
  '{\\bord1\\rAlt\\fs+2\\t(500,500,\\alpha&HFF&)}x{\\fs99}y',
  'x',
];

describe('firstStateInto', () => {
  it('equals the first fragment of evalStates at every time, prefix memo included', () => {
    const sc = parseScript(HEAD + TEXTS.map((t) => `Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,${t}\n`).join(''));
    const out = copyState(stateFromStyle(sc.styles.get('Default') as AssStyle));
    for (const ev of sc.events) {
      const line = prepareLine(ev, sc.styles, sc.info);
      for (const t of [0, 100, 250, 499, 500, 501, 900, 1500, 2000]) {
        expect({ ...firstStateInto(line, t, sc.styles, out) }).toEqual(evalStates(line, t, sc.styles)[0]);
      }
    }
  });
});
