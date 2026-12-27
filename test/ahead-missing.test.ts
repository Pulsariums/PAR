import { describe, expect, it } from 'vitest';

import { SpriteCache } from '../src/canvas/SpriteCache';
import { Ahead } from '../src/canvas/warm/ahead';

/** The missing list gives the same answer as scanning every wanted key, through stores, evictions, pins and releases. */
describe('Ahead.check with a watched cache', () => {
  it('equals a full scan', () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    const cache = new SpriteCache<{ bytes: number }>(4000);
    const ahead = new Ahead(cache);
    const wanted = new Map<string, number>();
    for (let step = 0; step < 4000; step++) {
      const k = `k${rnd(300)}`;
      const op = rnd(10);
      if (op < 4) { const ms = rnd(1000); ahead.hold(k, ms + rnd(500), ms); if (!wanted.has(k) || ms < wanted.get(k)!) wanted.set(k, Math.min(ms, wanted.get(k) ?? Infinity)); }
      else if (op < 8) cache.put(k, { bytes: 50 + rnd(200) }, ahead.wants(k));
      else if (op < 9) ahead.release(rnd(1500));
      else if (rnd(50) === 0) cache.clear();
      const scan = (() => { let out = Infinity; for (const key of ['', ...Array.from({ length: 300 }, (_, i) => `k${i}`)]) { if (!ahead.wants(key)) continue; const w = (ahead as unknown as { wanted: Map<string, { ms: number }> }).wanted.get(key)!; if (w.ms < out && !cache.has(key)) out = w.ms; } return out; })();
      expect(ahead.check((key) => cache.has(key))).toBe(scan);
    }
  });
});
