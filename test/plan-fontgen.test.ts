import { describe, expect, it } from 'vitest';

import { planLine } from '../src/canvas/plan';
import { ev, kit } from './helpers/warmKit';

describe('canvas plan and late fonts', () => {
  it('rebuilds the cached sprite spec of a still line when the font generation changes (a face loaded after the first frame)', () => {
    const k = kit(ev(0, 5000, '\\fs40', 'K'), { mode: 'canvas' });
    const line = k.lines().visibleAt(100)[0];
    let ratio = 0.9, generation = 0;
    const fonts = { get generation() { return generation; }, resolve: () => ({ family: 'X, sans-serif', weight: 400, italic: false, ratio, ratioSource: 'default', status: 'missing', verified: false, mapped: false, syntheticBold: false, syntheticItalic: false, faceId: null }) };
    const env = { ...k.env, fonts } as typeof k.env;
    expect(planLine(line, 100, env, new Set(), { blur: 0 }).spec.ratio).toBe(0.9);
    ratio = 0.556; // the face finished loading: the resolver now knows its metrics...
    expect(planLine(line, 100, env, new Set(), { blur: 0 }).spec.ratio).toBe(0.9); // ...same generation: still the cached plan
    generation = 1; // ...and the font layer says so
    expect(planLine(line, 100, env, new Set(), { blur: 0 }).spec.ratio).toBe(0.556);
  });
});
