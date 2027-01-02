import { takesPartInStacking } from '../layout/Stacking';
import { findStyle } from '../parser/StyleParser';
import type { AssEvent, AssStyle, ScriptInfo, Transition } from '../types/script';

import { createMoveParams, createPosParams } from './LineAnim';
import { isPlated } from './plated';
import { lineMemo, type LineMemo } from './lineMemo';
import { assignState, copyState, foldOps, stateFromStyle, styleBase, type FoldEnv, type TextState } from './State';

/** An event with everything that does not depend on time or screen size resolved once. */
export interface PreparedLine {
  event: AssEvent;
  style: AssStyle;
  durationMs: number;
  /** Numpad alignment after `\an`/`\a`. */
  an: number;
  /** Effective wrap style (`\q` or script WrapStyle). */
  wrapStyle: number;
  /** Effective margins (event margins override style margins when non-zero). */
  margins: { l: number; r: number; v: number };
  positioned: boolean;
  /** Takes part in collision stacking (see `layout/Stacking.ts`). */
  stacks: boolean;
  /** `Kerning: yes` in the script header; libass shapes without kerning by default. */
  kerning: boolean;
  /** Needs shadow/outline/fill plates (blur or translucent fill with a border), see `anim/plated.ts`. */
  plated: boolean;
  /** True when anything changes over time (`\t`, `\move`, `\fad`, `\fade`, karaoke). */
  animated: boolean;
  /** True when at least one fragment contains a `\t` transition. */
  hasTransitions: boolean;
  /** `\t(...\clip(x1,y1,x2,y2)...)` transitions from all fragments, in order. */
  clipTransitions: Transition[];
  /** Whole script area: where `\t(\clip)` starts when the line has no rect clip. */
  fullRect: [number, number, number, number];
  /** Cached 6 Float32 values [x1, y1, x2, y2, t1, t2] for numeric interpolation (or null when not positioned). */
  moveParams?: Float32Array | null;
  /** Renderer memo slots (see `lineMemo.ts`). */
  memo?: LineMemo;
  /** Optional precomputed state at t=0 shared by template lines (read-only; only set for single-fragment lines). */
  zeroState?: TextState;
}

export const prepareLine = (ev: AssEvent, styles: Map<string, AssStyle>, info: ScriptInfo): PreparedLine => {
  const style = findStyle(styles, ev.style);
  const lt = ev.lineTags;
  const durationMs = Math.max(0, Math.round((ev.end - ev.start) * 1000));
  let moveParams: Float32Array | null = null;
  if (lt.move) {
    moveParams = lt.moveParams ??= createMoveParams(lt.move, durationMs);
  } else if (lt.pos) {
    moveParams = lt.moveParams ??= createPosParams(lt.pos, durationMs);
  }
  let transitions: Transition[] | null = null;
  let hasKaraoke = false;
  for (let i = 0; i < ev.fragments.length; i++) {
    const f = ev.fragments[i];
    if (f.karaoke) hasKaraoke = true;
    for (let j = 0; j < f.ops.length; j++) {
      const o = f.ops[j];
      if (o.type === 't') {
        if (!transitions) transitions = [o];
        else transitions.push(o);
      }
    }
  }
  const hasTransitions = transitions !== null && transitions.length > 0;
  const animated = hasTransitions || !!lt.move || !!lt.fad || !!lt.fade || hasKaraoke;
  return {
    event: ev,
    style,
    durationMs,
    an: lt.an ?? style.alignment,
    wrapStyle: lt.q ?? info.wrapStyle,
    margins: {
      l: ev.marginL || style.marginL,
      r: ev.marginR || style.marginR,
      v: ev.marginV || style.marginV,
    },
    positioned: !!(lt.pos || lt.move),
    kerning: info.kerning,
    stacks: takesPartInStacking(lt, hasTransitions),
    plated: isPlated(ev, style, styles),
    animated,
    hasTransitions,
    clipTransitions: transitions ? transitions.filter((t) => !!t.clip) : [],
    fullRect: [0, 0, info.playResX, info.playResY],
    moveParams,
  };
};

/** The fold environment of `firstStateInto`, reused: a new one per call was an allocation per animated line per frame. */
let intoLine: PreparedLine | null = null;
let intoStyles: Map<string, AssStyle> | null = null;
const intoEnv: FoldEnv = {
  t: 0,
  durationMs: 0,
  resetStyle: (name) => (name === null ? intoLine!.style : intoStyles!.get(name) ?? intoLine!.style),
};

/**
 * The state of the first fragment at `t` (what `evalStates(line, t, styles)[0]` is), written into `out` without allocating. The
 * canvas reads one fragment per line and only until its next call: the about 1000 animated lines of a Yomi no Tsugai 15 opening frame
 * made a new state each, which lived just long enough to make V8 allocate every later one directly in the old generation.
 */
export const firstStateInto = (line: PreparedLine, t: number, styles: Map<string, AssStyle>, out: TextState): TextState => {
  intoLine = line;
  intoStyles = styles;
  intoEnv.t = t;
  intoEnv.durationMs = line.durationMs;
  const frag = line.event.fragments[0];
  if (!frag) return assignState(out, styleBase(line.style));
  // The ops before the first `\t` give the same state at every t: folded once per line, then only the rest is folded per frame.
  const memo = lineMemo(line);
  let pre = memo.prefix;
  if (!pre || pre.styles !== styles || pre.ops !== frag.ops) {
    let from = frag.ops.findIndex((o) => o.type === 't');
    if (from < 0) from = frag.ops.length;
    const s = foldOps(copyState(styleBase(line.style)), frag.ops.slice(0, from), intoEnv);
    memo.prefix = pre = { styles, ops: frag.ops, state: copyState(s), from };
  }
  assignState(out, pre.state as TextState);
  const r = foldOps(out, frag.ops, intoEnv, pre.from);
  if (r !== out) assignState(out, r);
  return out;
};

/**
 * State of the first fragment at t=0 without the prefix memo: a one-shot key computation (a strip candidate is keyed
 * once and then grouped) pays no copyState/findIndex memo it will never reuse.
 */
export const stateAtZeroInto = (line: PreparedLine, styles: Map<string, AssStyle>, out: TextState): TextState => {
  intoLine = line;
  intoStyles = styles;
  intoEnv.t = 0;
  intoEnv.durationMs = line.durationMs;
  const frag = line.event.fragments[0];
  if (!frag) return assignState(out, styleBase(line.style));
  assignState(out, styleBase(line.style));
  const r = foldOps(out, frag.ops, intoEnv, 0);
  if (r !== out) assignState(out, r);
  return out;
};

/**
 * Text state of every fragment at `t` ms since line start: the ordered ops of fragments
 * 0..N folded over the line style (libass evaluates tags sequentially, so order matters).
 */
export const evalStates = (line: PreparedLine, t: number, styles: Map<string, AssStyle>): TextState[] => {
  const env = {
    t,
    durationMs: line.durationMs,
    // `\r<unknown>` falls back to the line style (libass `lookup_style_strict`).
    resetStyle: (name: string | null) => (name === null ? line.style : styles.get(name) ?? line.style),
  };
  const out: TextState[] = [];
  let st = stateFromStyle(line.style);
  const frags = line.event.fragments;
  for (let i = 0; i < frags.length; i++) {
    st = foldOps(st, frags[i].ops, env);
    // The last fragment's state is never folded again: it is kept as it is instead of copied.
    out.push(i === frags.length - 1 ? st : { ...st });
  }
  return out;
};
