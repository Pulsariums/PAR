import type { PreparedLine } from '../anim/Prepared';
import { frameMs as frameStart, frameRate } from '../core/time';
import type { LineEnv } from '../render/LineView';

import type { ClipShape } from '../render/clipCss';

import { bakeable, bakeKey } from './bake';
import type { Dropped } from './paint';
import { isStill, planLine, specAt } from './plan';
import { sparseSamples } from './sparse';
import type { DrawItem, SpriteSpec } from './types';

/** Most frames of one event that are sampled for sprites (a `\t` that lasts longer than this at 24 fps is planned up to here; the rest is built when drawn). */
export const MAX_SAMPLES = 1200;

/** `\t` targets that only move, turn or shear the finished bitmap: they never change which sprite is drawn. */
const KEY_NEUTRAL: ReadonlySet<string> = new Set(['frz', 'fax', 'fay']);

/** True when a `\t` animates something the sprite is made of (size, blur, border, shadow, colours, spacing, scale): the key then changes with time. */
export const keyAnimated = (animated: ReadonlySet<string>): boolean => {
  for (const k of animated) if (!KEY_NEUTRAL.has(k)) return true;
  return false;
};

/**
 * Times (ms since line start) to sample so every sprite variant the event will need is seen. A event whose sprite cannot change
 * (`keyed` false: no `\t` on anything the sprite is made of, whatever it does to position, rotation, fade or clip) has one variant:
 * one sample. Otherwise every frame of its life, because quantised colours and blurs change class at arbitrary frames and a
 * sprite not built ahead is a sprite late for its frame. With `startMs` (the event's absolute start) the samples sit on the
 * frames that will actually be drawn: frames are at whole multiples of `frameMs`, not at the event's start offset.
 */
export const sampleTimes = (line: PreparedLine, frameMs: number, startMs?: number, keyed: boolean = line.animated, range?: readonly [number, number]): number[] => {
  if (!keyed) return [0];
  const out: number[] = [];
  if (startMs === undefined) {
    for (let t = 0; t < line.durationMs && out.length < MAX_SAMPLES; t += frameMs) out.push(Math.round(t));
    return out;
  }
  // The frames drawn are `frameStart(n, rate)` (exact NTSC fractions, see time.ts), not multiples of a rounded frame length.
  const rate = frameRate(1000 / frameMs);
  const from = Math.max(startMs, range?.[0] ?? startMs);
  let n = Math.max(0, Math.floor((from * rate.num) / (1000 * rate.den)) - 1);
  while (frameStart(n, rate) < from) n++;
  for (; out.length < MAX_SAMPLES; n++) {
    const rel = frameStart(n, rate) - startMs;
    if (range && startMs + rel >= range[1]) break;
    if (rel >= line.durationMs && out.length > 0) break;
    out.push(rel);
    if (rel >= line.durationMs) break;
  }
  return out;
};

/** A sprite one event needs: its cache key, the spec to build it from, when (absolute ms) it is first drawn and the last ms it may still be drawn. */
export interface SpriteReq {
  key: string;
  spec: SpriteSpec;
  ms: number;
  until: number;
  /** A complex vector clip that stays put: the clip-cut bitmap worth making once the sprite exists (see `bake.ts`). */
  bake?: { key: string; item: DrawItem; clip: ClipShape };
}

/**
 * Every distinct sprite an event needs over its life, in the order it is first drawn: the one derivation of "which sprites does this
 * event want" (the look-ahead, the warm plan and the script analyzer all use it, and it keys on the same `specAt` the draw uses).
 */
export const spriteRequests = (line: PreparedLine, env: LineEnv, animated: ReadonlySet<string>, frameMs: number, startMs: number, dropped: Dropped = { blur: 0 }, withBake = false): SpriteReq[] => {
  const seen = new Map<string, SpriteReq>();
  for (const r of spriteRequestSamples(line, env, animated, frameMs, startMs, dropped, withBake)) {
    const had = seen.get(r.key);
    if (had) had.until = Math.max(had.until, r.until);
    else seen.set(r.key, r);
  }
  return [...seen.values()];
};

/**
 * Resumable exact requests for a loaded range. Consecutive samples that resolve to the same sprite (the whole point of the draw-time
 * animated `\blur`: every frame of the blur animation shares one shape key) are merged into one request whose `until` reaches the
 * last of them, so the plan is fed one admission per distinct sprite instead of one per frame.
 */
export function* spriteRequestSamples(line: PreparedLine, env: LineEnv, animated: ReadonlySet<string>, frameMs: number, startMs: number, dropped: Dropped = { blur: 0 }, withBake = false, range?: readonly [number, number]): Generator<SpriteReq> {
  const keyed = keyAnimated(animated);
  // Clip bakes are for still lines only (`bakeable`); any other clipped line samples like an unclipped one.
  const clipped = withBake && !!(line.event.lineTags.clip || line.event.lineTags.vclip) && isStill(line, animated);
  const end = startMs + line.durationMs;
  if (range && (end <= range[0] || startMs >= range[1])) return;
  let prev: SpriteReq | null = null;
  const all = sampleTimes(line, frameMs, startMs, keyed, range);
  const sparse = keyed && !clipped ? sparseSamples(line, animated, all, frameMs) : null;
  for (const rel of sparse ?? all) {
    const { key, spec, alpha } = specAt(line, rel, env, animated, dropped);
    // A frame whose shared alpha is 0 is never drawn (CanvasPath skips it), so it asks for no sprite.
    if (!(alpha > 0)) continue;
    const at = startMs + rel;
    const bake = clipped ? bakeOf(line, rel, env, animated, dropped) : undefined;
    if (prev && prev.key === key && (prev.bake?.key ?? '') === (bake?.key ?? '')) { prev.until = Math.max(prev.until, keyed && !sparse ? at + frameMs : end); continue; }
    if (prev) yield prev;
    prev = { key, spec, ms: range ? Math.max(at, range[0]) : at, until: keyed && !sparse ? at + frameMs : end, bake };
  }
  if (prev) yield prev;
}

const bakeOf = (line: PreparedLine, rel: number, env: LineEnv, animated: ReadonlySet<string>, dropped: Dropped): SpriteReq['bake'] => {
  // Only a still line is ever baked (`bakeable`): the frame-by-frame clips of a typeset opening are not, and planning each of their
  // samples in full only to find that out was a third of the look-ahead's time there.
  if (!isStill(line, animated)) return undefined;
  const item = planLine(line, rel, env, animated, dropped);
  const clip = bakeable(item);
  return clip ? { key: bakeKey(item, clip), item, clip } : undefined;
};
