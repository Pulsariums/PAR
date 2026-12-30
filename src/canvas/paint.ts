import type { TextState } from '../anim/State';
import { blurSigma } from '../render/blur';
import { layering } from '../render/plates';
import { fontPx, xRatio, type StyleEnv } from '../render/textCss';

import { colourCss, MIN_SIGMA_DEVICE, qSigma, qSize } from './quant';
import type { PlateSpec, SpriteSpec, Wrap } from './types';

/**
 * libass glyph fallback for a particle: when the resolved face maps none of the sprite's code points and one other loaded face maps
 * them all, the sprite is drawn in that face at its own size (see `FragmentView.applyRuns`). Mixed text keeps the resolved face.
 */
type Face = ReturnType<StyleEnv['fonts']['resolve']>;
/**
 * The answer per (resolved face, sprite text): the same particle is asked about on every frame it is drawn. The resolved face object
 * is replaced whenever the usable faces change (the font layer starts its lookups over), so a stale answer is never found.
 */
const picks = new WeakMap<Face, { gen: number | undefined; byText: Map<string, Face | null> }>();
const PICKS_PER_FACE = 4096;

const fallbackFace = (text: string, env: StyleEnv, st: TextState): Face | null => {
  const fonts = env.fonts;
  if (!fonts.fallback) return null;
  const r = fonts.resolve(st.fn, st.b, st.i);
  let memo = picks.get(r);
  if (!memo || memo.gen !== fonts.generation) picks.set(r, (memo = { gen: fonts.generation, byText: new Map() }));
  const hit = memo.byText.get(text);
  if (hit !== undefined) return hit;
  let pick: Face | null = null;
  for (const ch of text) {
    const f = fonts.fallback(r.faceId, ch.codePointAt(0)!, st.b, st.i);
    if (!f || (pick && pick.family !== f.family)) { pick = null; break; }
    pick = f;
  }
  if (memo.byText.size >= PICKS_PER_FACE) memo.byText.clear();
  memo.byText.set(text, pick);
  return pick;
};

const SIZE_KEYS = ['fs', 'fscx', 'fscy'] as const;
const EXACT_MIN_CHARS = 2;

/** Counts of details this resolution left out (`CanvasStats.detailDropped`). */
export interface Dropped { blur: number }

interface Used { bgr: number; a: number; key: 'c1' | 'c3' | 'c4' }

/** Alpha fields a spec's colours were made from (`specReuse` compares only these). */
export type AlphaKey = 'a1' | 'a3' | 'a4';
const ALPHA_OF = { c1: 'a1', c3: 'a3', c4: 'a4' } as const;

/**
 * Sprite spec (and the shared opacity) of one text state: what the DOM path expresses as plates / text-shadow / filter.
 *
 * When the line animates `\blur` (`animated` has `blur`) the plates are built sharp and the exact per-frame sigma goes into the
 * returned `sigma` (the `DrawItem.blur` the composition applies); `blurMax` (the largest `\blur` value the line reaches) reserves
 * `pad` = 3 sigma of margin on the bitmap so the draw-time tail cannot clip. Static blur stays baked into the plates exactly as
 * before. `sigma` is 0 for static sprites (their bitmap is complete as it is).
 */
export const buildSpec = (
  text: string, plated: boolean, st: TextState, env: StyleEnv & { devScale?: number }, kerning: boolean,
  animated: ReadonlySet<string>, dropped: Dropped, blurMax = 0, wrap?: Wrap,
): { spec: SpriteSpec; alpha: number; sigma: number; alphaKeys: AlphaKey[] } => {
  const f = env.devScale ?? 1;
  const font = fallbackFace(text, env, st) ?? env.fonts.resolve(st.fn, st.b, st.i);
  const l = layering(st, env, false);
  const bs = env.borderScale;
  const anim = animated.has('blur');
  const exact = blurSigma(st.blur, env.blurScale ?? 1);
  // Below the device-pixel threshold the blur is invisible and left out, exactly as the baked path leaves it out.
  const live = exact * f >= MIN_SIGMA_DEVICE ? exact : 0;
  // The plate blur baked into the bitmap: static = the exact sigma (unchanged from before); animated = none (applied at
  // composition, per frame).
  const baked = qSigma(exact, false);
  const sigma = anim ? 0 : (baked * f >= MIN_SIGMA_DEVICE ? baked : 0);
  if (st.blur > 0 && (anim ? live : sigma) === 0) dropped.blur++;
  const c1: Used = { bgr: st.c1, a: st.a1, key: 'c1' };
  const c3: Used = { bgr: st.c3, a: st.a3, key: 'c3' };
  const c4: Used = { bgr: st.c4, a: st.a4, key: 'c4' };
  const plan: Array<{ u: Used; plate: Omit<PlateSpec, 'fill' | 'stroke' | 'shadow'>; fill: boolean; stroke: boolean; shadow?: Used; sc?: Used }> = [];
  const base = { strokeW: l.border * 2, dx: 0, dy: 0, blur: 0, carve: false };
  if (plated) {
    if (l.shadowKept) plan.push({ u: c4, plate: { ...base, dx: st.xshad * bs, dy: st.yshad * bs, blur: sigma, carve: l.border > 0 && !l.fillInShadow }, fill: true, stroke: l.border > 0 });
    if (l.border > 0) plan.push({ u: c3, plate: { ...base, blur: sigma, carve: !l.fillInBorder }, fill: false, stroke: true });
    plan.push({ u: c1, plate: { ...base, strokeW: 0, blur: l.blurFill ? sigma : 0 }, fill: true, stroke: false });
  } else {
    const shadow = l.shadowOn ? c4 : undefined;
    plan.push({ u: c1, plate: { ...base, strokeW: l.border * 2, blur: sigma }, fill: true, stroke: l.border > 0, shadow, sc: c3 });
  }
  // One shared alpha is applied when drawing (cheap fades, shared bitmaps); different alphas are baked into the colours.
  const usedAlpha = plan.flatMap((p) => [p.u, ...(p.shadow ? [p.shadow] : []), ...(p.sc && p.stroke ? [p.sc] : [])]);
  const alphas = usedAlpha.map((u) => u.a);
  const shared = alphas.every((a) => a === alphas[0]);
  const col = (u: Used): string => colourCss(u.bgr, animated.has(u.key), shared ? null : u.a);
  const plates: PlateSpec[] = plan.map((p) => ({
    ...p.plate,
    fill: p.fill ? col(p.u) : null,
    stroke: p.stroke ? col(p.sc ?? p.u) : null,
    shadow: p.shadow ? { dx: st.xshad * bs, dy: st.yshad * bs, colour: col(p.shadow) } : null,
  }));
  // Size: the glyphs are rasterised at the size they are drawn (`\fs` x `\fscy`, `\fscx` as the horizontal ratio), as libass
  // rasterises them, unless a `\t` animates the size: then a 6 % size class is shared between frames and rescaled at draw time.
  // A rescaled bitmap moves every glyph of a long line by up to 3 % of its distance from the anchor and softens the strokes
  // (Yomi no Tsugai 15 opening lyric line vs libass: mean error 9.9 rescaled, 6.1 exact).
  // Short particles (one or two characters, the bulk of karaoke effects) keep the shared class: their rescale error stays under
  // a pixel and sharing them keeps the sprite count down (exact sizes for every particle: 2339 -> 8620 sprites at 45 s).
  const exactSize = text.length > EXACT_MIN_CHARS && !SIZE_KEYS.some((k) => animated.has(k));
  const spec: SpriteSpec = {
    text, family: font.family, weight: font.weight, italic: font.italic, size: exactSize ? fontPx(st) : qSize(st.fs), ratio: font.ratio,
    rx: exactSize ? xRatio(st) : 1, spacing: exactSize ? (st.fsp * st.fscy) / 100 : st.fsp, kerning, plates, scale: f,
  };
  if (wrap) spec.wrap = wrap;
  if (anim) {
    // Room for the widest tail the animation can reach (libass clamps `\blur` at BLUR_MAX, so this is bounded by the same figure
    // the baked path already carries for its largest class): three sigmas of the envelope maximum.
    spec.animBlur = true;
    spec.pad = 3 * blurSigma(Math.max(blurMax, st.blur), env.blurScale ?? 1);
  }
  return { spec, alpha: shared ? 1 - alphas[0] / 255 : 1, sigma: anim ? live : 0, alphaKeys: usedAlpha.map((u) => ALPHA_OF[u.key]) };
};
