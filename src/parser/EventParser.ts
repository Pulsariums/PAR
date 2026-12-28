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
