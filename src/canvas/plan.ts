import { lineMemo } from '../anim/lineMemo';
import { clipAt, fadeAlphaAt, positionAt } from '../anim/LineAnim';
import { firstStateInto, type PreparedLine } from '../anim/Prepared';
import { copyState, stateFromStyle, type TextState } from '../anim/State';
import { alignX, alignY, marginAnchor } from '../layout/Anchor';
import { clipShape, type ClipShape } from '../render/clipCss';
import { xRatio } from '../render/textCss';
import type { LineEnv } from '../render/LineView';
import type { AssStyle, StateOp } from '../types/script';

import { specKey } from './key';
import { buildSpec, type Dropped } from './paint';
import { reuseSpec } from './specReuse';
import { cachedStates } from './states';
import { wrapRoom } from './eligibility';
import type { DrawItem, SpriteSpec, Wrap } from './types';

/**
 * The largest `\blur` value a line can reach over its life (raw tag units, clamped later by `blurSigma`): every `blur` set target of
 * every `\t` and of the fragment prefixes. A `\t` interpolates between its endpoints, so no intermediate frame exceeds the maximum of
 * the targets; relative (`~`) values are folded in as an extra bound on top. Memoized per line (the ops do not change).
 */
const blurEnvelope = (line: PreparedLine): number => {
  const memo = lineMemo(line);
  let m = memo.envelope;
  if (m === undefined) {
    m = 0;
    let rel = 0;
    const walk = (ops: readonly StateOp[]): void => {
      for (const o of ops) {
        if (o.type === 'set') {
          if (o.key === 'blur' && typeof o.value === 'number') {
            if (o.relative) rel += Math.abs(o.value);
            else m = Math.max(m!, o.value);
          }
        } else if (o.type === 't') walk(o.ops);
      }
    };
    for (const f of line.event.fragments) walk(f.ops);
    memo.envelope = m = Math.max(m, m + rel);
  }
  return m;
};

/** Clip regions of a line at `t`: its rect/vector `\clip` (animated by `\t(\clip)`) and the separate vector clip. */
const clipsAt = (line: PreparedLine, t: number): ClipShape[] => {
  const tags = line.event.lineTags;
  const out: ClipShape[] = [];
  const main = clipShape(line.clipTransitions.length === 0 ? tags.clip : clipAt(tags.clip, line.clipTransitions, t, line.durationMs, line.fullRect));
  if (main) out.push(main);
  const v = clipShape(tags.vclip);
  if (v) out.push(v);
  return out;
};

/**
 * Every event whose clip and placement stay put is cut ahead, however short. On an RTX 4060 laptop (Edge, Skia Graphite) a frame where
 * hundreds of frame-by-frame typeset events with their own vector clips appear spent 100 to 180 ms in the GPU process rasterising the
 * clip paths; cut ahead by the look-ahead, each is a plain bitmap that the GPU batch draws.
 */
const MIN_BAKE_MS = 0;

/** The wrap of a line that may break into rows (`SpriteSpec.wrap`), once per line. */
const wrapOf = (line: PreparedLine): Wrap | undefined => {
  const memo = lineMemo(line);
  if (memo.wrap === undefined) {
    const room = wrapRoom(line);
    memo.wrap = room > 0 ? { room, style: line.wrapStyle, ax: alignX(line.an), ay: alignY(line.an) } : null;
  }
  return (memo.wrap as Wrap | null) ?? undefined;
};

export const isStill = (line: PreparedLine, animated: ReadonlySet<string>): boolean =>
  line.durationMs >= MIN_BAKE_MS && !line.event.lineTags.move && line.clipTransitions.length === 0 && !animated.has('fs') && !animated.has('fscx') && !animated.has('fscy');

interface InvariantPlan {
  envDevScale: number;
  /** Font generation the spec was resolved with: a face that loads later changes family, ratio and fallback. */
  fontGen: number;
  spec: SpriteSpec;
  key: string;
  alpha: number;
  sigma: number;
  xr: number;
  rot: number;
  size: number;
  ax: number;
  ay: number;
  shx: number;
  shy: number;
  still: boolean;
}

/**
 * The spec of an animated line's state. The look-ahead and the draw both ask for every frame of the about 1000 animated lines of a
 * Yomi no Tsugai 15 opening frame; `reuseSpec` keeps the line's last spec while the state would build the same one.
 */
interface Resolved { st: TextState; spec: SpriteSpec; key: string; alpha: number; sigma: number }
/** Reused results: read by the caller before the next call (`planLine`, `specAt`, the look-ahead), so nothing is allocated per frame. */
const scratchState: TextState = copyState(stateFromStyle({} as AssStyle));
const out: Resolved = { st: scratchState, spec: null as unknown as SpriteSpec, key: '', alpha: 0, sigma: 0 };
const animatedSpec = (line: PreparedLine, t: number, env: LineEnv, animated: ReadonlySet<string>, dropped: Dropped): Resolved => {
  const st = firstStateInto(line, t, env.styles, scratchState);
  const b = reuseSpec(line, st, env.devScale ?? 1, env.borderScale, env.blurScale ?? 1, env.fonts.generation ?? 0, animated, dropped, () => {
    const r = buildSpec(line.event.fragments[0].text, line.plated, st, env, line.kerning, animated, dropped, blurEnvelope(line), wrapOf(line));
    return { spec: r.spec, key: specKey(r.spec), alpha: r.alpha, sigma: r.sigma, alphaKeys: r.alphaKeys, alphaFrom: undefined };
  });
  out.st = st;
  out.spec = b.spec;
  out.key = b.key;
  out.alpha = b.alphaFrom ? 1 - st[b.alphaFrom] / 255 : b.alpha;
  out.sigma = b.sigma;
  return out;
};

/** What the sprite of one event at `t` ms since line start is made of: its spec, cache key, the shared opacity and the draw-time sigma (no placement, no clip). */
export const specAt = (line: PreparedLine, t: number, env: LineEnv, animated: ReadonlySet<string>, dropped: Dropped): { spec: SpriteSpec; key: string; alpha: number; sigma: number } => {
  if (!line.hasTransitions) {
    // The look-ahead fills the same memo the draw reads: a line's first frame on screen then builds nothing.
    const inv = invariantOf(line, env, animated, dropped);
    out.spec = inv.spec;
    out.key = inv.key;
    out.alpha = inv.alpha;
    out.sigma = inv.sigma;
    return out;
  }
  return animatedSpec(line, t, env, animated, dropped);
};

/** The time-independent plan of a line with no `\t` (built once per scale and font generation). */
const invariantOf = (line: PreparedLine, env: LineEnv, animated: ReadonlySet<string>, dropped: Dropped): InvariantPlan => {
  const devScale = env.devScale ?? 1;
  const fontGen = env.fonts.generation ?? 0;
  let inv = lineMemo(line).invariant as InvariantPlan | undefined;
  if (inv && inv.envDevScale === devScale && inv.fontGen === fontGen) return inv;
  const st = cachedStates(line, 0, env.styles)[0];
  const { spec, alpha, sigma } = buildSpec(line.event.fragments[0].text, line.plated, st, env, line.kerning, animated, dropped, blurEnvelope(line), wrapOf(line));
  const xr = xRatio(st);
  inv = {
    envDevScale: devScale, fontGen, spec, key: specKey(spec), alpha, sigma, xr, rot: -st.frz, size: (st.fs * st.fscy) / 100,
    ax: alignX(line.an), ay: alignY(line.an), shx: st.fax * xr, shy: xr > 0 ? st.fay / xr : 0, still: isStill(line, animated),
  };
  lineMemo(line).invariant = inv;
  return inv;
};

/**
 * The frame plan of one event: everything the canvas needs at `t` ms since line start, resolved from the same state evaluation
 * (`evalStates`, `positionAt`, `fadeAlphaAt`, `clipAt`) the DOM path uses. Pure: no canvas, no DOM.
 */
export const planLine = (line: PreparedLine, t: number, env: LineEnv, animated: ReadonlySet<string>, dropped: Dropped): DrawItem => {
  if (!line.hasTransitions) {
    const inv = invariantOf(line, env, animated, dropped);
    const anchor = positionAt(line.event.lineTags, t, line.durationMs) ?? marginAnchor(line.an, line.margins, env.layout, env.layout.bottomInset ?? env.bottomInset ?? 0);
    const fade = fadeAlphaAt(line.event.lineTags, t, line.durationMs);
    return {
      id: line.event.id, index: line.event.index, layer: line.event.layer, spec: inv.spec, key: inv.key,
      alpha: inv.alpha * (1 - fade / 255), anchor, org: line.event.lineTags.org ?? anchor, rot: inv.rot,
      size: inv.size, rx: inv.xr, ax: inv.ax, ay: inv.ay, clip: clipsAt(line, t),
      shx: inv.shx, shy: inv.shy,
      blur: inv.sigma > 0 ? inv.sigma : undefined,
      still: inv.still,
    };
  }
  const { st, spec, key, alpha, sigma } = animatedSpec(line, t, env, animated, dropped);
  const anchor = positionAt(line.event.lineTags, t, line.durationMs) ?? marginAnchor(line.an, line.margins, env.layout, env.layout.bottomInset ?? env.bottomInset ?? 0);
  const fade = fadeAlphaAt(line.event.lineTags, t, line.durationMs);
  const xr = xRatio(st);
  return {
    id: line.event.id, index: line.event.index, layer: line.event.layer, spec, key,
    alpha: alpha * (1 - fade / 255), anchor, org: line.event.lineTags.org ?? anchor, rot: -st.frz,
    size: (st.fs * st.fscy) / 100, rx: xr, ax: alignX(line.an), ay: alignY(line.an), clip: clipsAt(line, t),
    shx: st.fax * xr, shy: xr > 0 ? st.fay / xr : 0,
    blur: sigma > 0 ? sigma : undefined,
    still: isStill(line, animated),
  };
};
