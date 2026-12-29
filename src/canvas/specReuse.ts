import { lineMemo } from '../anim/lineMemo';
import type { PreparedLine } from '../anim/Prepared';
import { copyState, type TextState } from '../anim/State';

import type { AlphaKey, Dropped } from './paint';
import type { SpriteSpec } from './types';

/**
 * The last spec of each animated line, reused while the frame's state would build the same one.
 *
 * Most `\t` of the Yomi no Tsugai 15 opening animate a colour or an alpha (c1 and a1: 417 000 of 420 000 spec builds in 90 s). An
 * animated colour is quantised to 5 bits per channel and a non-shared alpha to sixteenths, so neighbouring frames almost always
 * build the very same spec; a shared alpha is not part of the spec at all (it is the draw-time opacity). Every field `buildSpec`
 * could read is compared: exact, except animated colours (their quantised class) and alphas (their class, or the shared value).
 */

const q5 = (bgr: number): number => {
  const q = (v: number): number => Math.min(255, Math.round(v / 8) * 8);
  return q(bgr & 0xff) | (q((bgr >> 8) & 0xff) << 8) | (q((bgr >> 16) & 0xff) << 16);
};
const aClass = (a: number): number => Math.round((1 - Math.min(255, Math.max(0, a)) / 255) * 16);

/** `alphaFrom`: the spec's colours share one alpha, so the draw-time opacity is read from this field of each frame's state. */
export interface Built { spec: SpriteSpec; key: string; alpha: number; sigma: number; alphaKeys: AlphaKey[]; alphaFrom: AlphaKey | undefined }
interface Reuse { env: [number, number, number, number]; animated: ReadonlySet<string>; q1: boolean; q3: boolean; q4: boolean; st: TextState; built: Built; shared: boolean; dropsBlur: boolean }

const sharedOf = (st: TextState, keys: readonly AlphaKey[]): boolean => {
  for (let i = 1; i < keys.length; i++) if (st[keys[i]] !== st[keys[0]]) return false;
  return true;
};

/** The spec of `st` for `line`, built by `build` only when the last one does not fit. */
export const reuseSpec = (line: PreparedLine, st: TextState, devScale: number, borderScale: number, blurScale: number, fontGen: number, animated: ReadonlySet<string>, dropped: Dropped, build: () => Built): Built => {
  const m = lineMemo(line).reuse as Reuse | undefined;
  const e = m?.env;
  if (m && e && m.animated === animated && e[0] === devScale && e[1] === borderScale && e[2] === blurScale && e[3] === fontGen && fits(m, st)) {
    if (m.dropsBlur) dropped.blur++;
    return m.built;
  }
  const before = dropped.blur;
  const built = build();
  if (sharedOf(st, built.alphaKeys)) built.alphaFrom = built.alphaKeys[0];
  lineMemo(line).reuse = { env: [devScale, borderScale, blurScale, fontGen], animated, q1: animated.has('c1'), q3: animated.has('c3'), q4: animated.has('c4'), st: copyState(st), built, shared: sharedOf(st, built.alphaKeys), dropsBlur: dropped.blur > before } satisfies Reuse;
  return built;
};

const fits = (m: Reuse, st: TextState): boolean => {
  const o = m.st;
  if (st.style !== o.style || st.fn !== o.fn || st.fs !== o.fs || st.b !== o.b || st.i !== o.i || st.u !== o.u || st.s !== o.s) return false;
  if (st.fscx !== o.fscx || st.fscy !== o.fscy || st.fsp !== o.fsp || st.frx !== o.frx || st.fry !== o.fry || st.frz !== o.frz || st.fax !== o.fax || st.fay !== o.fay) return false;
  if (st.xbord !== o.xbord || st.ybord !== o.ybord || st.xshad !== o.xshad || st.yshad !== o.yshad || st.blur !== o.blur || st.be !== o.be || st.pbo !== o.pbo) return false;
  if (st.c2 !== o.c2 || st.a2 !== o.a2) return false;
  // `layering` reads whether an alpha is fully opaque or fully transparent.
  if (edge(st.a1) !== edge(o.a1) || edge(st.a3) !== edge(o.a3) || edge(st.a4) !== edge(o.a4)) return false;
  if (!sameColour(st.c1, o.c1, m.q1) || !sameColour(st.c3, o.c3, m.q3) || !sameColour(st.c4, o.c4, m.q4)) return false;
  const keys = m.built.alphaKeys;
  if (sharedOf(st, keys) !== m.shared) return false;
  if (m.shared) return true;
  for (let i = 0; i < keys.length; i++) if (aClass(st[keys[i]]) !== aClass(o[keys[i]])) return false;
  return true;
};
const edge = (a: number): number => (a === 0 ? 0 : a === 255 ? 2 : 1);
const sameColour = (a: number, b: number, quantised: boolean): boolean => (quantised ? q5(a) === q5(b) : a === b);
