import { describe, expect, it } from 'vitest';

import { fallbackFaces, resolveFallback, resolveFont, type PoolFace } from '../src/fonts/resolver';

const face = (id: string, family: string, ratio: number, cov: number[]): PoolFace => ({
  id, family, families: [family.toLowerCase()], fullNames: [], weight: 400, italic: false, boldFlag: false, ratio, source: 'user',
  coverage: Uint32Array.from(cov),
});

describe("host fallback faces (a host's downloaded Noto: libass's last step, the fonts it was given)", () => {
  const latin = face('a', 'Latin', 0.55, [0x20, 0x7e]);
  const noto = face('n', 'Noto Sans JP', 0.86, [0x20, 0x7e, 0x3040, 0x30ff, 0x4e00, 0x9fff]);
  const other = face('o', 'Other', 0.79, [0x4e00, 0x9fff]);
  const named = (f: string): boolean => f === 'latin' || f === 'other';
  it('only user faces of a family the script never names', () => {
    expect(fallbackFaces([latin, noto, other, { ...noto, id: 'p', source: 'provider' }], named).map((f) => f.id)).toEqual(['n']);
  });
  it('draws a glyph the named face lacks from the host fallback face, at its own size', () => {
    const r = resolveFallback([latin, noto, other], 'a', 0x6f22, 0, false, fallbackFaces([latin, noto, other], named));
    expect(r?.faceId).toBe('n');
    expect(r?.ratio).toBe(0.86);
  });
  it('a letter missing from a page the named face does have goes to the system fallback (libass), not the host face', () => {
    const tr = face('t', 'Latin', 0.55, [0x20, 0x7e, 0x131, 0x131]);
    expect(resolveFallback([tr, noto], 't', 0x11f, 0, false, [{ ...noto, coverage: Uint32Array.from([0x20, 0x17f, 0x4e00, 0x9fff]) }])).toBeNull();
  });
  it('the same family still comes first; no host face maps it => null (browser fallback)', () => {
    const cjk = face('b', 'Latin', 0.79, [0x4e00, 0x9fff]);
    expect(resolveFallback([latin, cjk, noto], 'a', 0x6f22, 0, false, [noto])?.faceId).toBe('b');
    expect(resolveFallback([latin, noto], 'a', 0xac00, 0, false, [noto])).toBeNull();
  });
  it('a system font gets the host faces after the generic family in its CSS list', () => {
    const probe = { installed: () => null, ratio: () => null, clear: () => {} } as never;
    expect(resolveFont({ faces: [noto], fontMap: {}, probe, tail: '"Noto Sans JP"' }, 'Arial', 0, false).family).toBe('"Arial", sans-serif, "Noto Sans JP"');
    expect(resolveFont({ faces: [latin], fontMap: {}, probe, tail: '"Noto Sans JP"' }, 'Latin', 0, false).family).toBe('"Latin", sans-serif, "Noto Sans JP"');
  });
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
