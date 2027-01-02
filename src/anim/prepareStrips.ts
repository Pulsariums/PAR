import type { AssEvent, AssStyle, ClipSpec, ScriptInfo } from '../types/script';
import { parseClip } from '../parser/ClipParser';
import { parseText, type ParsedText } from '../parser/TextParser';

import { prepareLine, stateAtZeroInto, type PreparedLine } from './Prepared';
import type { TextState } from './State';

interface ClipLocation {
  start: number;
  end: number;
  inverse: boolean;
  body: string;
}

const nextClipTag = (text: string, from: number): number => {
  const a = text.indexOf('\\clip', from);
  const b = text.indexOf('\\iclip', from);
  if (a < 0) return b;
  if (b < 0) return a;
  return a < b ? a : b;
};

/**
 * Finds the one top-level `\clip(...)` / `\iclip(...)` of a simple event text and returns its character range. Any
 * ambiguity (no clip, multiple clips, malformed tag, tag outside a closed override block, any `\t`) returns null so the
 * caller uses the general parser. The tag itself is parsed with the real `parseClip`, only the parse of the other tags
 * and the drawing text is shared between events whose text differs only in that clip.
 */
const findSingleClip = (text: string): ClipLocation | null => {
  if (text.indexOf('\\t') >= 0) return null;
  const i = nextClipTag(text, 0);
  if (i < 0) return null;
  const inverse = text.startsWith('\\iclip', i);
  const paren = i + (inverse ? 6 : 5);
  if (text.charCodeAt(paren) !== 40) return null;
  const close = text.indexOf(')', paren + 1);
  if (close < 0) return null;
  const openBrace = text.lastIndexOf('{', i);
  if (openBrace < 0 || openBrace < text.lastIndexOf('}', i)) return null;
  const closeBrace = text.indexOf('}', paren);
  if (closeBrace < 0 || closeBrace < close) return null;
  if (nextClipTag(text, close + 1) >= 0) return null;
  return { start: i, end: close + 1, inverse, body: text.slice(paren + 1, close) };
};

const copyEvent = (ev: AssEvent, parsed: ParsedText, lineTags: AssEvent['lineTags']): AssEvent => ({
  id: ev.id,
  index: ev.index,
  layer: ev.layer,
  start: ev.start,
  end: ev.end,
  style: ev.style,
  name: ev.name,
  marginL: ev.marginL,
  marginR: ev.marginR,
  marginV: ev.marginV,
  effect: ev.effect,
  text: ev.text,
  fragments: parsed.fragments,
  lineTags,
  unknownTags: parsed.unknownTags,
});

const fnv = (h: number, c: number): number => Math.imul(h ^ c, 16777619) >>> 0;
const hashStr = (h: number, s: string): number => {
  for (let i = 0; i < s.length; i++) h = fnv(h, s.charCodeAt(i));
  return fnv(h, s.length);
};
const numBytes = new ArrayBuffer(8);
const numF64 = new Float64Array(numBytes);
const numU32 = new Uint32Array(numBytes);
const hashNum = (h: number, v: number): number => {
  numF64[0] = v;
  h = fnv(h, numU32[0]);
  return fnv(h, numU32[1]);
};

interface TemplateRec {
  layer: number; style: string; name: string; effect: string; marginL: number; marginR: number; marginV: number;
  start: number; end: number;
  prefix: string; suffix: string; startLen: number; suffixLen: number;
  line: PreparedLine; parsed: ParsedText; zeroState?: TextState;
}

/**
 * Prepares a window of events for coalescing. A simple event whose text differs from another only in its single
 * `\clip(...)`/`\iclip(...)` tag reuses the parsed tags/drawing and the `prepareLine` result of the first one; only the
 * clip is parsed per event. Every other event goes through the general `prepareLine`.
 */
export const prepareWindowLines = (
  events: readonly AssEvent[],
  styles: Map<string, AssStyle>,
  info: ScriptInfo,
): PreparedLine[] => {
  const out: PreparedLine[] = new Array(events.length);
  // One bucket per template hash: lookups hash the tag-free text without building the sans/key strings, and compare the
  // exact prefix/suffix segments only on a hash hit (frames in a strip-major file are not adjacent).
  const templates = new Map<number, TemplateRec[]>();
  const clips = new Map<string, ClipSpec | null>();
  const ensureParsed = (ev: AssEvent): AssEvent => {
    if (ev.fragments !== undefined) return ev;
    const parsed = parseText(ev.text);
    return copyEvent(ev, parsed, parsed.lineTags);
  };
  let lastComplexBody = '';
  let lastComplexInverse = false;
  let lastComplexKey = '';
  let lastComplexClip: ClipSpec | null = null;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const text = ev.text;
    const loc = findSingleClip(text);
    if (!loc) {
      out[i] = prepareLine(ensureParsed(ev), styles, info);
      continue;
    }
    let body = loc.body;
    let b0 = body.length ? body.charCodeAt(0) : 0;
    if (b0 === 32 || b0 === 9 || b0 === 10 || b0 === 13) {
      body = body.trim();
      b0 = body.length ? body.charCodeAt(0) : 0;
    }
    let clip: ClipSpec | null;
    if ((b0 | 32) === 109 && body.indexOf(',') < 0) {
      // Simple vector clip (`m ...` without a top-level comma) is the common strip form: parseClip would do the same.
      clip = { inverse: loc.inverse, drawing: body, scale: 1 };
    } else {
      let clipKey = `${loc.inverse ? 1 : 0}|${loc.body}`;
      if (loc.body === lastComplexBody && loc.inverse === lastComplexInverse) { clipKey = lastComplexKey; clip = lastComplexClip; } else {
        let c = clips.get(clipKey);
        if (c === undefined) {
          c = parseClip(loc.body, loc.inverse);
          clips.set(clipKey, c);
        }
        clip = c;
        lastComplexBody = loc.body; lastComplexInverse = loc.inverse; lastComplexKey = clipKey; lastComplexClip = c;
      }
    }
    if (!clip) {
      out[i] = prepareLine(ensureParsed(ev), styles, info);
      continue;
    }
    const startLen = loc.start;
    const suffixLen = text.length - loc.end;
    let h = 2166136261;
    h = fnv(h, ev.layer);
    h = hashStr(h, ev.style);
    h = hashStr(h, ev.name);
    h = hashStr(h, ev.effect);
    h = fnv(h, ev.marginL); h = fnv(h, ev.marginR); h = fnv(h, ev.marginV);
    h = hashNum(h, ev.start); h = hashNum(h, ev.end);
    h = fnv(h, startLen); h = fnv(h, suffixLen);
    for (let k = 0; k < startLen; k++) h = fnv(h, text.charCodeAt(k));
    for (let k = loc.end; k < text.length; k++) h = fnv(h, text.charCodeAt(k));
    let bucket = templates.get(h);
    let rec: TemplateRec | undefined;
    if (bucket) {
      for (let q = 0; q < bucket.length; q++) {
        const r = bucket[q];
        if (r.layer === ev.layer && r.style === ev.style && r.name === ev.name && r.effect === ev.effect
          && r.marginL === ev.marginL && r.marginR === ev.marginR && r.marginV === ev.marginV
          && r.start === ev.start && r.end === ev.end
          && r.startLen === startLen && r.suffixLen === suffixLen
          && text.startsWith(r.prefix) && text.endsWith(r.suffix)) { rec = r; break; }
      }
    }
    if (!rec) {
      const sans = text.slice(0, startLen) + text.slice(loc.end);
      const parsed = parseText(sans);
      const base = copyEvent(ev, parsed, parsed.lineTags);
      const line = prepareLine(base, styles, info);
      const zeroState = parsed.fragments.length === 1 ? stateAtZeroInto(line, styles, {} as TextState) : undefined;
      rec = {
        layer: ev.layer, style: ev.style, name: ev.name, effect: ev.effect,
        marginL: ev.marginL, marginR: ev.marginR, marginV: ev.marginV, start: ev.start, end: ev.end,
        prefix: text.slice(0, startLen), suffix: text.slice(loc.end), startLen, suffixLen,
        line, parsed, zeroState,
      };
      if (!bucket) templates.set(h, bucket = []);
      bucket.push(rec);
    }
    const lineTags: AssEvent['lineTags'] = clip.drawing !== undefined
      ? { ...rec.parsed.lineTags, vclip: clip }
      : { ...rec.parsed.lineTags, clip };
    const event = copyEvent(ev, rec.parsed, lineTags);
    out[i] = { ...rec.line, event, memo: undefined, zeroState: rec.zeroState };
  }
  return out;
};
