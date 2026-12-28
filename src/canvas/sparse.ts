import type { PreparedLine } from '../anim/Prepared';
import type { ResetOp, SetOp, Transition } from '../types/script';

const LIGHT: ReadonlySet<string> = new Set(['frz', 'fax', 'fay', 'blur', 'a1', 'a2', 'a3', 'a4']);
const ALPHA: ReadonlySet<string> = new Set(['a1', 'a2', 'a3', 'a4']);

/**
 * Look-ahead samples for a line whose `\t` only moves it, blurs it (draw-time, one key) or fades its alphas. The sprite can then
 * change only where an alpha crosses 0 or 255 (`layering`), which happens at the edges of the alpha `\t` windows, so sampling the
 * line start, end and the first frames at and after each window's two edges finds every sprite it needs instead of resolving every frame. This only
 * decides what is built AHEAD: the draw resolves its own key on every frame, so a sprite this misses is built when first drawn and
 * the pixels are the same. `null` = sample every frame (anything else animates the sprite).
 */
export const sparseSamples = (line: PreparedLine, animated: ReadonlySet<string>, rels: number[], frameMs: number): number[] | null => {
  if (rels.length <= 6) return null;
  for (const k of animated) if (!LIGHT.has(k)) return null;
  const want: number[] = [rels[0], rels[rels.length - 1]];
  const walk = (ops: readonly (SetOp | ResetOp | Transition)[]): boolean => {
    for (const o of ops) {
      if (o.type === 'r') return false;
      if (o.type !== 't') continue;
      if (!o.ops.some((x) => x.type === 'r' || (x.type === 'set' && ALPHA.has(x.key)))) continue;
      const t1 = o.t1, t2 = o.t2 ?? line.durationMs;
      want.push(t1, t1 + frameMs, t2 - frameMs, t2);
    }
    return true;
  };
  for (const f of line.event.fragments) if (!walk(f.ops)) return null;
  const pick = new Set<number>();
  for (const t of want) {
    // The first sampled frame at or after t: the frame on which the change shows.
    let lo = 0, hi = rels.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (rels[mid] < t) lo = mid + 1; else hi = mid; }
    pick.add(rels[lo]);
  }
  return [...pick].sort((a, b) => a - b);
};
