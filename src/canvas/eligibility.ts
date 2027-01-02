import type { PreparedLine } from '../anim/Prepared';
import { SOFT_BREAK, type SetOp, type StateOp } from '../types/script';

import type { RenderMode } from './types';

/** Tags the canvas path reproduces exactly; anything else (3D rotation, `\be`, karaoke, underline...) stays DOM. */
const ALLOWED = new Set(['fn', 'fs', 'b', 'i', 'fscx', 'fscy', 'fsp', 'frz', 'fax', 'fay', 'xbord', 'ybord', 'xshad', 'yshad', 'blur', 'c1', 'c2', 'c3', 'c4', 'a1', 'a2', 'a3', 'a4']);
/** Longest line drawn as one sprite (the bitmap side limit takes over above it). */
const MAX_LINE_CHARS = 120;
/**
 * Upper bound of a character's advance as a share of the font size, by class (above the widths of common sans and serif faces,
 * Liberation Sans Bold being the widest of the script's lyric faces), so a line that might wrap is broken by measurement.
 */
const advance = (ch: string): number => {
  if (/[\s\u00a0.,:;'!|ijlIftr\u0131]/.test(ch)) return 0.42;
  if (/[mwMW%@\u00c6\u00e6\u0152\u0153\u00bc-\u00be]/.test(ch)) return 1.0;
  if (ch !== ch.toLowerCase() || /[&\u00a9\u00ae]/.test(ch)) return 0.8;
  if (/[\u0000-\u024f]/.test(ch)) return 0.68;
  return 1.05;
};

export interface Complexity {
  eligible: boolean;
  /** Why not (empty when eligible). */
  reason: string;
  /** Rough DOM cost of the line: filters and plates dominate. */
  score: number;
  /** State keys a `\t` animates (their sprite variants are quantised). */
  animated: ReadonlySet<string>;
}

const opsOf = (line: PreparedLine): StateOp[] => line.event.fragments.flatMap((f) => f.ops);

const NO_ANIMATED: ReadonlySet<string> = new Set();

/** Single drawing fragment: never eligible for the canvas path (the first eligibility branch, needed before any state work). */
export const isDrawingLine = (line: PreparedLine): boolean => {
  const f = line.event.fragments;
  return f.length === 1 && f[0].drawingScale > 0;
};

const badOp = (o: StateOp): string => {
  if (o.type === 'r') return 'reset';
  if (o.type === 'set') return badSet(o);
  for (const s of o.ops) {
    if (s.type === 'r') return 'reset';
    const r = badSet(s);
    if (r) return r;
  }
  return '';
};

const badSet = (o: SetOp): string => {
  if (o.key === 'be' && o.value !== null && Number(o.value) === 0) return '';
  return ALLOWED.has(o.key) ? '' : `tag ${o.key}`;
};

/** True when the line surely stays on one line in libass (else its sprite carries `SpriteSpec.wrap`): `\q2`, or no wider (by a generous estimate) than the space it may wrap in. */
const oneLine = (line: PreparedLine, text: string, chars: number): boolean => {
  if (!/[ \u00a0]/.test(text)) return true;
  if (line.wrapStyle === 2) return true;
  let fs = line.style.fontSize, sx = line.style.scaleX, sp = 0;
  for (const o of opsOf(line)) {
    const sets = o.type === 'set' ? [o] : o.type === 't' ? o.ops : [];
    for (const x of sets) {
      if (x.type !== 'set') continue;
      const v = Number(x.value);
      if (!Number.isFinite(v)) continue;
      if (x.key === 'fs') fs = Math.max(fs, v);
      else if (x.key === 'fscx') sx = Math.max(sx, v);
      else if (x.key === 'fsp') sp = Math.max(sp, v);
    }
  }
  const room = line.fullRect[2] - line.fullRect[0] - line.margins.l - line.margins.r;
  let em = 0;
  for (const ch of text) em += advance(ch);
  return em * fs * sx / 100 + chars * Math.max(0, sp) <= room;
};

/** Width a line may wrap in (layout units), or 0 when it cannot wrap. */
export const wrapRoom = (line: PreparedLine): number => {
  const text = line.event.fragments[0]?.text ?? '';
  if (oneLine(line, text, [...text].length)) return 0;
  return line.fullRect[2] - line.fullRect[0] - line.margins.l - line.margins.r;
};

/** Pure decision whether one event can be drawn by the canvas path, and how expensive it is as DOM. */
export const analyzeLine = (line: PreparedLine): Complexity => {
  const no = (reason: string): Complexity => ({ eligible: false, reason, score: 0, animated: NO_ANIMATED });
  const f = line.event.fragments;
  if (f.length !== 1) return no('fragments');
  const frag = f[0];
  if (frag.drawingScale > 0) return no('drawing');
  if (frag.karaoke) return no('karaoke');
  if (line.stacks) return no('stacking');
  if (line.style.borderStyle === 3) return no('box');
  if (/[\t\n\r\f\v\u2028\u2029⁠]/.test(frag.text) || frag.text.includes(SOFT_BREAK) || frag.text.length === 0) return no('whitespace');
  let chars = 0;
  for (const _ of frag.text) chars++;
  // Spaces: one sprite holds the whole line as libass draws it when the line cannot wrap and has no space at either end (libass
  // trims those for the alignment). A lyric line drawn by the DOM goes through the browser's own SVG filters, whose GPU programs it
  // builds the first time each blur width shows, mid-playback (an Edge trace on an RTX 4060 laptop, 2026-12-30).
  // A line that may wrap is one sprite of rows broken as libass breaks them (`canvas/wrap.ts`, the measured widths decide). Text
  // with no space never wraps (libass breaks only at spaces), whatever its length.
  const spaced = /[ \u00a0]/.test(frag.text);
  if (spaced && frag.text !== frag.text.trim()) return no('whitespace');
  if (chars > MAX_LINE_CHARS) return no('long');
  const animated = new Set<string>();
  for (const o of opsOf(line)) {
    const bad = badOp(o);
    if (bad) return no(bad);
    const sets = (o.type === 'set' ? [o] : o.type === 't' ? o.ops : []).filter((x): x is SetOp => x.type === 'set');
    for (const x of sets) {
      if (o.type === 't') animated.add(x.key);
    }
  }
  const score = 1 + (line.plated ? 3 : 0) + (line.animated ? 1 : 0) + (line.event.lineTags.clip || line.event.lineTags.vclip ? 1 : 0);
  return { eligible: true, reason: '', score, animated };
};

/** Total score at which `'auto'` starts routing qualifying lines to the canvas (about 10 plain particles). */
export const AUTO_LOAD = 24;

/** Mode of a line that just appeared: `load` = summed score of the qualifying lines visible now (this one included). */
export const chooseMode = (mode: RenderMode, c: Complexity, load: number, canvasBusy: boolean): 'dom' | 'canvas' => {
  if (mode === 'dom' || !c.eligible) return 'dom';
  if (mode === 'canvas') return 'canvas';
  return load >= AUTO_LOAD || canvasBusy ? 'canvas' : 'dom';
};
