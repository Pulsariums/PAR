import { describe, expect, it } from 'vitest';

import { drawingBounds, parseDrawing, rectOfDrawing } from '../src/parser/DrawingParser';
import { fastClip } from '../src/render/clipFast';
import { drawingToPath } from '../src/render/drawingPath';

const slow = (t: string, s: number) => {
  const c = parseDrawing(t);
  return { d: drawingToPath(c, s), bbox: drawingBounds(c), rect: rectOfDrawing(c) };
};

describe('fast vector clip', () => {
  it('gives what the general parser gives for m, n, l and b', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const num = () => { const r = rnd(); return r < 0.6 ? String(Math.floor(rnd() * 2000 - 200)) : r < 0.8 ? (rnd() * 900).toFixed(rnd() < 0.5 ? 2 : 4) : r < 0.9 ? '-.5' : '1e2'; };
    const cases = ['m 0 0 l 10 0 10 10 0 10', 'm 5 5 l 9 5 9 9 5 9 5 5', 'm0 0l10 10', 'l 3 4', 'm 1 2 b 3 4 5 6 7 8 9', 'm 1 2 3 4 n 5 6 l 7 8 x 9', '', 'm 1', 'q 1 2 m 3 4 l +5 6.'];
    for (let n = 0; n < 300; n++) {
      let t = '';
      const cmds = 1 + Math.floor(rnd() * 12);
      for (let c = 0; c < cmds; c++) t += ' ' + 'mnlb'[Math.floor(rnd() * 4)] + Array.from({ length: Math.floor(rnd() * 8) }, num).join(' ');
      cases.push(t);
    }
    for (const t of cases) for (const s of [1, 3]) {
      const a = fastClip(t, s)!, b = slow(t, s);
      expect(a.d).toBe(b.d);
      expect(a.bbox).toEqual(b.bbox);
      expect(a.rect).toEqual(b.rect);
    }
  });
  it('leaves splines to the general path', () => {
    expect(fastClip('m 0 0 s 1 1 2 2 3 3 c', 1)).toBeNull();
  });
});
