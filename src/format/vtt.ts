import { parseTime } from '../parser/TimeParser';
import { parseText } from '../parser/TextParser';
import type { AssEvent, CueSettings } from '../types/script';

/** A parsed WebVTT / SRT cue before it becomes an `AssEvent`. */
export interface Cue {
  /** Seconds. */
  start: number;
  end: number;
  /** ASS text field: `{\b1}`-style tags, `\N` breaks. */
  text: string;
  settings: CueSettings;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00A0',
};

/** `&amp;` / `&#233;` / `&#xE9;` => the character; unknown entities stay as written. */
const decodeEntities = (s: string): string =>
  s.replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, body: string) => {
    if (body[0] !== '#') return ENTITIES[body.toLowerCase()] ?? all;
    const hex = body[1] === 'x' || body[1] === 'X';
    const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

const ASS_TAG: Record<string, [open: string, close: string]> = {
  b: ['{\\b1}', '{\\b0}'],
  i: ['{\\i1}', '{\\i0}'],
  u: ['{\\u1}', '{\\u0}'],
};

/** Cue payload => ASS text: b/i/u become override tags, br a `\N`, everything else (`c`, `v`, `ruby`, `rt`, timestamps) is dropped. */
const toAssText = (raw: string): string => {
  const text = raw.replace(/<\d{1,3}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?>/g, '');
  let out = '';
  let pos = 0;
  const re = /<\/?[a-zA-Z][^<>]*>/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    out += decodeEntities(text.slice(pos, m.index));
    pos = m.index + m[0].length;
    const name = /^<\/?\s*([a-zA-Z][\w-]*)/.exec(m[0])?.[1]?.toLowerCase() ?? '';
    if (name === 'br') out += '\\N';
    else if (ASS_TAG[name]) out += ASS_TAG[name][/^<\//.test(m[0]) ? 1 : 0];
  }
  out += decodeEntities(text.slice(pos));
  return out.replace(/\r?\n/g, '\\N');
};

const SETTING_KEYS = ['align', 'line', 'position', 'size', 'vertical', 'region'] as const;

/** `align:center line:90%` => `{ align: 'center', line: '90%' }`. Values may contain commas (`line:45%,start`). */
const parseSettings = (raw: string): CueSettings => {
  const out: CueSettings = {};
  for (const token of raw.trim().split(/\s+/)) {
    const at = token.indexOf(':');
    if (at <= 0) continue;
    const key = token.slice(0, at).toLowerCase();
    if ((SETTING_KEYS as readonly string[]).includes(key)) out[key as (typeof SETTING_KEYS)[number]] = token.slice(at + 1);
  }
  return out;
};

/** One cue => one `AssEvent` (`Default` style, index in file order). */
export const cueEvent = (cue: Cue, index: number): AssEvent => {
  const parsed = parseText(cue.text);
  const ev: AssEvent = {
    id: String(index),
    index,
    layer: 0,
    start: cue.start,
    end: cue.end,
    style: 'Default',
    name: '',
    marginL: 0,
    marginR: 0,
    marginV: 0,
    effect: '',
    text: cue.text,
    fragments: parsed.fragments,
    lineTags: parsed.lineTags,
    unknownTags: parsed.unknownTags,
  };
  if (Object.keys(cue.settings).length > 0) ev.cue = cue.settings;
  return ev;
};

/**
 * WebVTT (with or without a `WEBVTT` header block) and SRT (comma decimals) => events.
 * `NOTE` / `STYLE` / `REGION` blocks, the header block and cue identifiers are skipped.
 */
export const parseVtt = (input: string): AssEvent[] => {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const cues: Cue[] = [];
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split('\n');
    const head = lines.find((l) => l.trim() !== '')?.trim() ?? '';
    if (!head) continue;
    if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/i.test(head)) continue;
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at === -1) continue;
    const arrow = lines[at].indexOf('-->');
    const start = parseTime(lines[at].slice(0, arrow));
    const after = lines[at].slice(arrow + 3).trim();
    const endToken = after.split(/\s+/)[0] ?? '';
    const end = parseTime(endToken);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const body = toAssText(lines.slice(at + 1).join('\n').trim()).trim();
    if (!body) continue;
    cues.push({ start, end, text: body, settings: parseSettings(after.slice(endToken.length)) });
  }
  return cues.map((cue, i) => cueEvent(cue, i));
};
