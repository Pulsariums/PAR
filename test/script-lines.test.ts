import { describe, expect, it } from 'vitest';

import { changedRange, lineIndexOf, patchLines, type LineEdit } from '../src/core/scriptLines';
import { parseScript } from '../src/parser/ScriptParser';

const head = ['[Script Info]', 'ScriptType: v4.00+', '', '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,Arial,40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1',
  '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'];
const line = (i: number, t = `line ${i}`) => `Dialogue: 0,0:00:0${i % 10}.00,0:00:0${(i % 10) + 1}.00,Default,,0,0,0,,{\\b1}${t}`;
const strip = (s: ReturnType<typeof parseScript>) => s.events.map((e) => ({ ...e, fragments: e.fragments, lineTags: e.lineTags }));

describe('patchLines (line documents)', () => {
  for (const cr of ['', '\r']) {
    it(cr ? 'CRLF' : 'LF', () => {
      let lines = [...head, ...Array.from({ length: 12 }, (_, i) => line(i)), 'Comment: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,c', ''].map((l, i, a) => (i < a.length - 1 ? l + cr : l));
      let script = parseScript(lines.join('\n'));
      const index = lineIndexOf(lines, script)!;
      const steps: LineEdit[][] = [
        [{ from: head.length + 3, removed: 1, inserted: [line(3, 'edited, with comma') + cr] }],
        [{ from: head.length + 5, removed: 1, inserted: [line(5).replace('0:00:05.00', '0:00:05.50') + cr] }, { from: head.length + 1, removed: 1, inserted: [line(1, 'two edits') + cr] }],
        [{ from: head.length + 7, removed: 1, inserted: ['Dialogue: broken' + cr] }],
      ];
      for (const edits of steps) {
        let next = lines;
        for (const e of edits) { next = next.slice(); next.splice(e.from, e.removed, ...e.inserted); }
        const p = patchLines(index, script, lines, next, edits)!;
        expect(p).not.toBeNull();
        expect(strip(p.script)).toEqual(strip(parseScript(next.join('\n'))));
        lines = next;
        script = p.script;
      }
      // Inserting a line, or touching a header, is not a patch.
      const ins = [...lines.slice(0, head.length + 2), line(9) + cr, ...lines.slice(head.length + 2)];
      expect(patchLines(index, script, lines, ins, [{ from: head.length + 2, removed: 0, inserted: [line(9) + cr] }])).toBeNull();
      expect(patchLines(index, script, lines, lines, [{ from: 1, removed: 1, inserted: ['ScriptType: v4.00' + cr] }])).toBeNull();
    });
  }

  it('changedRange of sequential edits', () => {
    expect(changedRange([{ from: 5, removed: 1, inserted: ['a', 'b'] }, { from: 2, removed: 1, inserted: [] }])).toEqual({ from: 2, oldEnd: 6, newEnd: 6 });
  });
});
