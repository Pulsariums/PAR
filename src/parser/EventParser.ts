import type { AssEvent } from '../types/script';

import { splitFields } from './sections';
import { parseText, type ParsedText } from './TextParser';
import { parseTime } from './TimeParser';

export const V4P_EVENT_FORMAT = 'layer,start,end,style,name,marginl,marginr,marginv,effect,text'.split(',');
export const V4_EVENT_FORMAT = 'marked,start,end,style,name,marginl,marginr,marginv,effect,text'.split(',');

/**
 * libass keeps the raw Text of every event and parses its override tags only when the event is rendered (`ass_render_event`), so
 * loading a 100 000-line typeset script costs a field split per line. Events do the same here: `fragments`, `lineTags` and
 * `unknownTags` are own enumerable getters (spread, JSON and deep equality read them like plain properties) shared by every
 * event; the parse is kept beside the event, not in it.
 */
const PARSED = new WeakMap<object, ParsedText>();
const parsedOf = (ev: AssEvent): ParsedText => {
  let p = PARSED.get(ev);
  if (!p) PARSED.set(ev, (p = parseText(ev.text)));
  return p;
};
/**
 * Forgets the parse of `ev` (the next read parses its text again). A long script that plays through would otherwise keep the
 * parse of every line it ever drew: the timeline lets go of lines far behind the playhead and their parse with them.
 */
export const releaseParsed = (ev: AssEvent): void => { PARSED.delete(ev); };

const LAZY: PropertyDescriptorMap = {
  fragments: { enumerable: true, get(this: AssEvent) { return parsedOf(this).fragments; } },
  lineTags: { enumerable: true, get(this: AssEvent) { return parsedOf(this).lineTags; } },
  unknownTags: { enumerable: true, get(this: AssEvent) { return parsedOf(this).unknownTags; } },
};

const int = (v: string | undefined): number => {
  const n = v === undefined ? NaN : parseInt(v.trim(), 10);
  return Number.isFinite(n) ? n : 0;
};

/**
 * One `Dialogue:` value => AssEvent, or an error message. `index` is the position among all
 * Dialogue lines of the file and is the only source of the id (deterministic, never random).
 */
export const parseDialogue = (fields: string[], value: string, index: number): AssEvent | string => {
  const textIdx = fields.indexOf('text');
  const values = splitFields(value, fields.length);
  if (textIdx === -1 || values.length < fields.length) return 'too few fields';
  const get = (k: string): string | undefined => {
    const i = fields.indexOf(k);
    return i === -1 ? undefined : values[i];
  };
  const start = parseTime(get('start') ?? '');
  const end = parseTime(get('end') ?? '');
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'invalid time';
  const text = values[textIdx].replace(/[\r\t ]+$/, ''); // libass drops trailing CR, TAB and spaces of the Text field
  const ev = {
    id: String(index),
    index,
    layer: int(get('layer')),
    start,
    end,
    style: (get('style') ?? 'Default').trim(),
    name: (get('name') ?? get('actor') ?? '').trim(),
    marginL: int(get('marginl')),
    marginR: int(get('marginr')),
    marginV: int(get('marginv')),
    effect: (get('effect') ?? '').trim(),
    text,
  };
  return Object.defineProperties(ev, LAZY) as AssEvent;
};

/** Plain event fields for crossing a Worker boundary without invoking the lazy parse getters. */
export interface WireAssEvent {
  id: string;
  index: number;
  layer: number;
  start: number;
  end: number;
  style: string;
  name: string;
  marginL: number;
  marginR: number;
  marginV: number;
  effect: string;
  text: string;
  /** Merged rect clip of a worker-coalesced strip line (overrides the line's own clip after parsing). */
  clip?: [number, number, number, number];
  /** Merged multi-contour vector clip path of a worker-coalesced slanted strip line (layout coords, scale 1). */
  vclip?: string;
  /** Exact convex quads (8 numbers each) of that merged mask; sent instead of the much larger path text. */
  quads?: Float32Array | number[];
}

/** Copies only the stored fields (never the `fragments`/`lineTags`/`unknownTags` getters) for postMessage. */
export const eventToWire = (e: AssEvent): WireAssEvent => ({
  id: e.id, index: e.index, layer: e.layer, start: e.start, end: e.end, style: e.style, name: e.name,
  marginL: e.marginL, marginR: e.marginR, marginV: e.marginV, effect: e.effect, text: e.text,
});

/** Rebuilds an event with the lazy getters from the plain wire fields. */
export const eventFromWire = (w: WireAssEvent): AssEvent => {
  const base = {
    id: w.id, index: w.index, layer: w.layer, start: w.start, end: w.end, style: w.style, name: w.name,
    marginL: w.marginL, marginR: w.marginR, marginV: w.marginV, effect: w.effect, text: w.text,
  };
  if (!w.clip && w.vclip === undefined && w.quads === undefined) return Object.defineProperties(base, LAZY) as AssEvent;
  const rect = w.clip;
  const vector = w.vclip;
  const quads = w.quads;
  let merged: AssEvent['lineTags'] | null = null;
  const lazy: PropertyDescriptorMap = {
    fragments: LAZY.fragments,
    unknownTags: LAZY.unknownTags,
    lineTags: {
      enumerable: true,
      get(this: AssEvent) {
        if (!merged) {
          merged = {
            ...parsedOf(this).lineTags,
            clip: rect ? { inverse: false, rect } : undefined,
            vclip: vector !== undefined || quads !== undefined
              ? { inverse: false, ...(vector === undefined ? {} : { drawing: vector, path: vector }), ...(quads === undefined ? {} : { quads }), scale: 1 }
              : undefined,
          };
        }
        return merged;
      },
    },
  };
  return Object.defineProperties(base, lazy) as AssEvent;
};

const V4P_FIELDS = 'layer,start,end,style,name,marginl,marginr,marginv,effect,text';

/** True when a lower-cased `Format:` folder list is the standard V4+ event layout. */
export const isStandardV4pFormat = (fields: readonly string[]): boolean => fields.join(',') === V4P_FIELDS;

/** `parseInt` on a character range: leading whitespace, sign, digits; trailing junk ignored; invalid => 0 (as `int()`). */
const parseIntRange = (s: string, a: number, b: number): number => {
  let i = a;
  while (i < b && s.charCodeAt(i) <= 32) i++;
  let sign = 1;
  if (i < b && (s.charCodeAt(i) === 45 || s.charCodeAt(i) === 43)) { if (s.charCodeAt(i) === 45) sign = -1; i++; }
  let v = 0, any = false;
  while (i < b) { const d = s.charCodeAt(i) - 48; if (d < 0 || d > 9) break; v = v * 10 + d; any = true; i++; }
  return any ? sign * v : 0;
};

/** `parseTime` on a character range (no intermediate substring): H:MM:SS[.cc] / MM:SS / seconds. */
export const parseTimeRange = (s: string, a: number, b: number): number => {
  let i = a;
  while (i < b && s.charCodeAt(i) <= 32) i++;
  const vals = [0, 0, 0];
  let count = 0;
  for (;;) {
    const d0 = i;
    let v = 0;
    while (i < b) {
      const c = s.charCodeAt(i);
      if (c < 48 || c > 57) break;
      v = v * 10 + (c - 48);
      i++;
    }
    if (i === d0 || count >= 3) return NaN;
    vals[count++] = v;
    if (i < b && s.charCodeAt(i) === 58) {
      if (count >= 3) return NaN;
      i++;
      if (i >= b || s.charCodeAt(i) < 48 || s.charCodeAt(i) > 57) return NaN;
      continue;
    }
    break;
  }
  let ms = 0;
  if (i < b && (s.charCodeAt(i) === 46 || s.charCodeAt(i) === 44)) {
    i++;
    let digits = 0;
    let frac = 0;
    while (i < b) {
      const c = s.charCodeAt(i);
      if (c < 48 || c > 57) break;
      if (digits < 3) frac = frac * 10 + (c - 48);
      digits++;
      i++;
    }
    if (digits === 0) return NaN;
    const used = Math.min(digits, 3);
    if (used === 1) frac *= 100;
    else if (used === 2) frac *= 10;
    ms = frac;
  }
  while (i < b && s.charCodeAt(i) <= 32) i++;
  if (i !== b) return NaN;
  const h = count === 3 ? vals[0] : 0;
  const min = count === 3 ? vals[1] : count === 2 ? vals[0] : 0;
  const sec = count === 3 ? vals[2] : count === 2 ? vals[1] : vals[0];
  return (((h * 60 + min) * 60 + sec) * 1000 + ms) / 1000;
};

/**
 * Fast parser for a standard V4+ `Dialogue:` line (the layout 99% of files use): scans commas and parses the numeric
 * fields from character ranges without `splitFields`/`splitKeyValue` arrays or per-field closures. Returns a string
 * (same meaning as `parseDialogue`) when the line is not a well-formed standard dialogue, so callers can fall back.
 */
export const parseDialogueStandardLine = (line: string, index: number, lazy = true): AssEvent | string => {
  const n = line.length;
  let p = 0;
  while (p < n && line.charCodeAt(p) <= 32) p++;
  if (n - p < 8) return 'too few fields';
  const key = 'dialogue:';
  let k = 0;
  while (k < 8) {
    const c = line.charCodeAt(p + k);
    if ((c | 32) !== key.charCodeAt(k)) {
      // Spaces between the key and ':' are allowed by `splitKeyValue().trim()`.
      if (k >= 8) break;
      return 'too few fields';
    }
    k++;
  }
  p += 8;
  while (p < n && line.charCodeAt(p) <= 32) p++;
  if (line.charCodeAt(p) !== 58) return 'too few fields';
  p++;
  const c0 = line.indexOf(',', p);
  if (c0 < 0) return 'too few fields';
  const c1 = line.indexOf(',', c0 + 1);
  if (c1 < 0) return 'too few fields';
  const c2 = line.indexOf(',', c1 + 1);
  if (c2 < 0) return 'too few fields';
  const c3 = line.indexOf(',', c2 + 1);
  if (c3 < 0) return 'too few fields';
  const c4 = line.indexOf(',', c3 + 1);
  if (c4 < 0) return 'too few fields';
  const c5 = line.indexOf(',', c4 + 1);
  if (c5 < 0) return 'too few fields';
  const c6 = line.indexOf(',', c5 + 1);
  if (c6 < 0) return 'too few fields';
  const c7 = line.indexOf(',', c6 + 1);
  if (c7 < 0) return 'too few fields';
  const c8 = line.indexOf(',', c7 + 1);
  if (c8 < 0) return 'too few fields';
  const start = parseTimeRange(line, c0 + 1, c1);
  const end = parseTimeRange(line, c1 + 1, c2);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'invalid time';
  let textEnd = n;
  while (textEnd > c8 + 1) {
    const c = line.charCodeAt(textEnd - 1);
    if (c === 13 || c === 9 || c === 32) textEnd--;
    else break;
  }
  const ev = {
    id: String(index),
    index,
    layer: parseIntRange(line, p, c0),
    start,
    end,
    style: line.slice(c2 + 1, c3).trim(),
    name: line.slice(c3 + 1, c4).trim(),
    marginL: parseIntRange(line, c4 + 1, c5),
    marginR: parseIntRange(line, c5 + 1, c6),
    marginV: parseIntRange(line, c6 + 1, c7),
    effect: line.slice(c7 + 1, c8).trim(),
    text: line.slice(c8 + 1, textEnd),
  };
  return lazy ? (Object.defineProperties(ev, LAZY) as AssEvent) : (ev as AssEvent);
};
