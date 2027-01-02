import { describe, expect, it } from 'vitest';

import { parseDrawing } from '../src/parser/DrawingParser';
import type { DrawCommand } from '../src/types/script';
import { fastClipQuad, fastClipRect } from '../src/render/clipFast';

/** Reference: `parseDrawing` + Scene's `extractRectFromDrawing` semantics (0.2 layout-unit tolerance), then scale. */
const extractRect = (cmds: DrawCommand[]): [number, number, number, number] | null => {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < cmds.length; i++) {
    const c = cmds[i];
    if (i === 0 ? c.cmd !== 'm' : c.cmd !== 'l') return null;
    if (c.pts.length !== 1) return null;
    pts.push(c.pts[0]);
  }
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.2;
  if (pts.length === 5 && near(pts[4][0], pts[0][0]) && near(pts[4][1], pts[0][1])) pts.pop();
  if (pts.length !== 4) return null;
  const isH = (p: [number, number], q: [number, number]): boolean => near(p[1], q[1]);
  const isV = (p: [number, number], q: [number, number]): boolean => near(p[0], q[0]);
  const ok = (isH(pts[0], pts[1]) && isV(pts[1], pts[2]) && isH(pts[2], pts[3]) && isV(pts[3], pts[0]))
    || (isV(pts[0], pts[1]) && isH(pts[1], pts[2]) && isV(pts[2], pts[3]) && isH(pts[3], pts[0]));
  if (!ok) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

const slowRect = (text: string, scale: number): [number, number, number, number] | null => {
  const r = extractRect(parseDrawing(text));
  if (!r) return null;
  const k = scale > 1 ? Math.pow(2, scale - 1) : 1;
  return [r[0] / k, r[1] / k, r[2] / k, r[3] / k];
};

describe('fastClipRect', () => {
  it('matches parseDrawing + extractRectFromDrawing on real Revir strip clips, including the 1.082 px sheared strip', () => {
    const clips = [
      '369.206 385.514 l 370.225 385.514 370.162 914.365 369.143 914.365',
      '368.63 385.833 l 369.65 385.833 369.625 915.242 368.605 915.242',
      '382.26 377.657 l 383.256 377.657 383.28 894.564 382.284 894.564',
    ];
    for (const body of clips) {
      const text = `m ${body}`;
      for (const scale of [1, 2, 3, 1.5]) {
        const a = fastClipRect(text, scale);
        const b = slowRect(text, scale);
        expect(a).not.toBeNull();
        expect(a).toEqual(b);
      }
    }
    const r = fastClipRect('m 369.206 385.514 l 370.225 385.514 370.162 914.365 369.143 914.365', 1)!;
    expect(r[0]).toBeCloseTo(369.143, 6);
    expect(r[2]).toBeCloseTo(370.225, 6);
    expect(r[1]).toBeCloseTo(385.514, 6);
    expect(r[3]).toBeCloseTo(914.365, 6);
  });

  it('accepts all start corners, windings, command splits and closing points within tolerance', () => {
    const cases = [
      'm 10 20 l 50 20 50 40 10 40',
      'm 10 20 l 50 20 50 40 10 40 10 20',
      'm 10 20 l 50 20 50 40 10 40 10.19 20.19', // closing point within 0.2
      'm 50 40 l 10 40 10 20 50 20 50.1 40.05', // other corner, opposite winding
      'm 50 20 l 50 40 10 40 10 20 50 20',
      'm 10 40 l 10 20 50 20 50 40',
      'm 10 20 l 50 20 l 50 40 l 10 40',
      'm 10 20 10 20 l 50 20 50 40 10 40', // extra pair repeats the m point -> second moveto rejected
    ];
    for (const text of cases) {
      const expected = slowRect(text, 1);
      expect(fastClipRect(text, 1)).toEqual(expected);
    }
    expect(fastClipRect(cases[0]!, 1)).toEqual([10, 20, 50, 40]);
    expect(fastClipRect(cases[1]!, 1)).toEqual([10, 20, 50, 40]);
    expect(fastClipRect(cases[2]!, 1)).toEqual([10, 20, 50, 40]);
    expect(fastClipRect(cases[7]!, 1)).toBeNull(); // two movetos are not one rectangle
  });

  it('rejects slants, slivers, triangles, extra contours and non-rect drawings', () => {
    expect(fastClipRect('m 0 0 l 10 0 10.5 10 0 10', 1)).toBeNull(); // 0.5 slant
    expect(fastClipRect('m 0 0 l 10 0 10 10 0 10 0 0.5', 1)).toBeNull(); // closing point off by 0.5
    expect(fastClipRect('m 0 0 l 10 0 10 10', 1)).toBeNull(); // triangle
    expect(fastClipRect('m 0 0 l 10 0 10 10 0 10 m 20 20 l 30 20 30 30 20 30', 1)).toBeNull(); // two contours
    expect(fastClipRect('m 0 0 l 0 0 0 0 0 0', 1)).toEqual([0, 0, 0, 0]);
    expect(fastClipRect('m 0 0 s 1 1 2 2 3 3 c', 1)).toBeNull(); // spline/curve
    expect(fastClipRect('m 0 0 l 10 0 10 10 0 10 b 1 1 2 2 3 3', 1)).toBeNull(); // bezier command
    expect(fastClipRect('m 0 0 n 1 1 l 10 0 10 10 0 10', 1)).toBeNull();
    expect(fastClipRect('', 1)).toBeNull();
    expect(fastClipRect('m 0 0 l 10 0', 1)).toBeNull();
  });

  it('fastClipQuad keeps exact slanted vertices and rejects non-quads', () => {
    const q = fastClipQuad('m 369.206 385.514 l 370.225 385.514 370.162 914.365 369.143 914.365', 1);
    expect(q).toEqual([369.206, 385.514, 370.225, 385.514, 370.162, 914.365, 369.143, 914.365]);
    expect(fastClipQuad('m 369.206 385.514 l 370.225 385.514 370.162 914.365 369.143 914.365 369.206 385.514', 1)).toEqual(q);
    expect(fastClipQuad('m 0 0 l 1 0 1.2 100 0 100', 1)).toEqual([0, 0, 1, 0, 1.2, 100, 0, 100]);
    expect(fastClipQuad('m 0 0 l 1 0 1 100', 1)).toBeNull(); // triangle
    expect(fastClipQuad('m 0 0 l 1 0 1 100 0 100 m 2 0 l 3 0 3 100 2 100', 1)).toBeNull(); // extra contour
    expect(fastClipQuad('m 0 0 s 1 1 2 2 3 3 c', 1)).toBeNull(); // spline/curve
  });

  it('matches the reference for arbitrary token streams, transforms and scales (fuzz)', () => {
    let seed = 123456789;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const num = () => {
      const r = rnd();
      return r < 0.5 ? String(Math.round((rnd() * 2000 - 500) * 1000) / 1000)
        : r < 0.75 ? (rnd() * 200 - 100).toFixed(rnd() < 0.5 ? 2 : 4)
          : r < 0.9 ? '-.5' : '1e2';
    };
    const fmt = (n: number): string => String(Math.round(n * 1e6) / 1e6);
    const tokens = ['m', 'n', 'l', 'b', 's', 'p', 'c', 'x'];
    for (let n = 0; n < 400; n++) {
      let t = '';
      const cmds = 1 + Math.floor(rnd() * 7);
      for (let c = 0; c < cmds; c++) t += ' ' + tokens[Math.floor(rnd() * tokens.length)] + ' ' + Array.from({ length: Math.floor(rnd() * 10) }, num).join(' ');
      for (const s of [1, 2, 3]) expect(fastClipRect(t, s)).toEqual(slowRect(t, s));
    }
    // axis-ish rectangles with arbitrary position/size/shear/rotation and scale
    for (let n = 0; n < 500; n++) {
      const x = (rnd() - 0.5) * 4000;
      const y = (rnd() - 0.5) * 4000;
      const w = rnd() < 0.3 ? 0.3 + rnd() * 2 : 1 + rnd() * 900;
      const h = rnd() < 0.3 ? 0.3 + rnd() * 2 : 1 + rnd() * 900;
      const shear = () => (rnd() - 0.5) * 0.3; // within and around the tolerance
      const angle = rnd() < 0.5 ? 0 : (rnd() - 0.5) * Math.PI * (rnd() < 0.5 ? 0.02 : 0.6);
      const cos = Math.cos(angle), sin = Math.sin(angle);
      const rot = (px: number, py: number): [number, number] => [x + px * cos - py * sin, y + px * sin + py * cos];
      const pts: Array<[number, number]> = [
        rot(0, 0), rot(w + shear(), shear()), rot(w + shear(), h + shear()), rot(shear(), h + shear()),
      ];
      const start = Math.floor(rnd() * 4);
      const dir = rnd() < 0.5 ? 1 : -1;
      const ordered = Array.from({ length: 4 }, (_, k) => pts[(start + dir * k + 4) % 4]!);
      const closed = rnd() < 0.5;
      const pt = (p: [number, number]): string => `${fmt(p[0])} ${fmt(p[1])}`;
      let text = `m ${pt(ordered[0]!)} l ${ordered.slice(1).map(pt).join(' ')}`;
      if (closed) {
        const p = ordered[0]!;
        text += ` ${fmt(p[0] + (rnd() - 0.5) * 0.1)} ${fmt(p[1] + (rnd() - 0.5) * 0.1)}`;
      }
      const scale = [1, 2, 3][Math.floor(rnd() * 3)];
      expect(fastClipRect(text, scale)).toEqual(slowRect(text, scale));
    }
  });
});
