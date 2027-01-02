// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { prepareLine, type PreparedLine } from '../src/anim/Prepared';
import { coalesceStripLines } from '../src/core/coalesce';
import { clipShape } from '../src/render/clipCss';
import { parseScript } from '../src/parser/ScriptParser';
import type { AssEvent } from '../src/types/script';

const HEAD = [
  '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 640', 'PlayResY: 360', '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,10,10,10,1', '',
  '[Events]',
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
].join('\n');

const build = (texts: string[]): { lines: PreparedLine[]; styles: ReturnType<typeof parseScript>['styles'] } => {
  const events = texts.map((t, i) => `Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,${t}`).join('\n');
  const script = parseScript(HEAD + '\n' + events + '\n');
  return { lines: script.events.map((e: AssEvent) => prepareLine(e, script.styles, script.info)), styles: script.styles };
};

const merge = (texts: string[]): PreparedLine[] => {
  const { lines, styles } = build(texts);
  return coalesceStripLines(lines, styles);
};

const rectStrip = (x: number, extra = ''): string =>
  `{\\pos(10,10)${extra}\\clip(${x},0,${x + 1},100)\\p1}m 0 0 l 100 0 100 100 0 100`;

describe('coalesceStripLines correctness contract', () => {
  it('merges touching opaque rect strips without filling gaps', () => {
    const touching = merge([rectStrip(0), rectStrip(1), rectStrip(2)]);
    expect(touching).toHaveLength(1);
    expect(touching[0].event.lineTags.clip?.rect).toEqual([0, 0, 3, 100]);

    // A gap may still share one element, but only as disjoint exact quads in a mask: never as a filled union rect.
    const withGap = merge([rectStrip(0), rectStrip(2)]);
    expect(withGap).toHaveLength(1);
    expect(withGap[0].event.lineTags.clip).toBeUndefined();
    expect(withGap[0].event.lineTags.vclip?.drawing?.match(/\bM\b/g)?.length).toBe(2);
    expect(clipShape(withGap[0].event.lineTags.vclip)?.rect).toBeUndefined();
  });

  it('keeps different drawings with the same command count apart', () => {
    const a = '{\\pos(10,10)\\clip(0,0,1,100)\\p1}m 0 0 l 10 0 10 10 0 10';
    const b = '{\\pos(10,10)\\clip(1,0,2,100)\\p1}m 0 0 l 20 0 20 20 0 20';
    const out = merge([a, b]);
    expect(out).toHaveLength(2);
    expect(out.some((l) => l.event.id.startsWith('coalesced:'))).toBe(false);
  });

  it('rejects rect and vector clip together, translucent strips and animated strips', () => {
    const rectAndVclip = '{\\pos(10,10)\\clip(0,0,1,100)\\clip(m 0 0 l 1 0 1 100 0 100)\\p1}m 0 0 l 100 0 100 100 0 100';
    expect(merge([rectAndVclip, rectAndVclip])).toHaveLength(2);

    expect(merge([rectStrip(0, '\\1a&H80&'), rectStrip(1, '\\1a&H80&')])).toHaveLength(2);
    expect(merge([rectStrip(0, '\\fad(0,100)'), rectStrip(1, '\\fad(0,100)')])).toHaveLength(2);
    expect(merge([
      '{\\pos(10,10)\\t(0,500,\\fscx200)\\clip(0,0,1,100)\\p1}m 0 0 l 100 0 100 100 0 100',
      '{\\pos(10,10)\\t(0,500,\\fscx200)\\clip(1,0,2,100)\\p1}m 0 0 l 100 0 100 100 0 100',
    ])).toHaveLength(2);
  });

  it('does not merge across an intervening line in paint order', () => {
    const out = merge([
      rectStrip(0),
      '{\\pos(10,10)\\clip(0,0,1,100)\\p1}m 0 0 l 50 0 50 50 0 50',
      rectStrip(1),
      rectStrip(2),
    ]);
    expect(out).toHaveLength(4);
    expect(out.some((l) => l.event.id.startsWith('coalesced:'))).toBe(false);
  });

  it('preserves exact slanted quad geometry instead of widening to a bounding box', () => {
    const q1 = '{\\pos(10,10)\\clip(m 0 0 l 1 0 0.9 100 0 100)\\p1}m 0 0 l 100 0 100 100 0 100';
    const q2 = '{\\pos(10,10)\\clip(m 1 0 l 2 0 1.9 100 1 100)\\p1}m 0 0 l 100 0 100 100 0 100';
    const out = merge([q1, q2]);
    expect(out).toHaveLength(1);
    const lt = out[0].event.lineTags;
    expect(lt.clip).toBeUndefined();
    expect(lt.vclip?.drawing).toContain('0.9 100');
    expect(lt.vclip?.drawing).toContain('1.9 100');
    // No synthetic [0,0,2,100] bounding rect: the mask is the two exact quads.
    const shape = clipShape(lt.vclip);
    expect(shape?.rect).toBeUndefined();
    expect(shape?.d).toContain('0.9 100');
    expect(shape?.d).toContain('1.9 100');
  });
});
