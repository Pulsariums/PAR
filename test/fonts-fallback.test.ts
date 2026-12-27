import { describe, expect, it } from 'vitest';

import { resolveFallback, type PoolFace } from '../src/fonts/resolver';

const face = (id: string, family: string, ratio: number, cov: number[]): PoolFace => ({
  id, family, families: [family.toLowerCase()], fullNames: [], weight: 400, italic: false, boldFlag: false, ratio, source: 'user',
  coverage: Uint32Array.from(cov),
});

describe('glyph fallback (libass: same family first, then the system; sized by its own face)', () => {
  const latin = face('a', 'Latin', 0.55, [0x20, 0x7e]);
  const cjk = face('b', 'Latin', 0.79, [0x3040, 0x30ff, 0x4e00, 0x9fff]); // a second face of the same family (a CJK subset file)
  it('returns the same-family face that maps the code point, with its own ratio', () => {
    const r = resolveFallback([latin, cjk], 'a', 0x50d5, 0, false);
    expect(r?.faceId).toBe('b');
    expect(r?.ratio).toBe(0.79);
  });
  it('never picks a loaded face of another family (libass asks the system then)', () => {
    expect(resolveFallback([latin, face('c', 'Other', 0.79, [0x4e00, 0x9fff])], 'a', 0x50d5, 0, false)).toBeNull();
  });
  it('returns null when the primary maps the code point, when no face maps it, or when coverage is unknown', () => {
    expect(resolveFallback([latin, cjk], 'a', 0x41, 0, false)).toBeNull();
    expect(resolveFallback([latin, cjk], 'a', 0xac00, 0, false)).toBeNull();
    expect(resolveFallback([{ ...latin, coverage: null }, cjk], 'a', 0x50d5, 0, false)).toBeNull();
    expect(resolveFallback([latin, cjk], null, 0x50d5, 0, false)).toBeNull();
  });
});

import { metricOverrides } from '../src/fonts/ratio';

describe('metric overrides (libass vertical metrics in the browser)', () => {
  const m = { unitsPerEm: 1000, winAscent: 1200, winDescent: 600, hheaAscent: 1200, hheaDescent: -280, typoAscent: 1200, typoDescent: -280, bboxYMin: -300, bboxYMax: 1100 };
  it('uses the win cell libass sizes with, and no line gap', () => {
    expect(metricOverrides(m)).toEqual({ ascentOverride: '120%', descentOverride: '60%', lineGapOverride: '0%' });
  });
  it('falls back like sizeRatio (hhea when win is empty) and is empty without metrics', () => {
    expect(metricOverrides({ ...m, winAscent: 0, winDescent: 0 })).toEqual({ ascentOverride: '120%', descentOverride: '28%', lineGapOverride: '0%' });
    expect(metricOverrides(null)).toEqual({});
  });
});
