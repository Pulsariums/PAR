import { parseDialogue, V4_EVENT_FORMAT, V4P_EVENT_FORMAT } from '../parser/EventParser';
import { parseFormat, splitKeyValue } from '../parser/sections';
import type { AssEvent, ParsedScript } from '../types/script';

import type { ScriptPatch } from './patch';

/** `from` line's `removed` lines replaced by `inserted` (line numbers of the document the edit was made on). */
export interface LineEdit {
  readonly from: number;
  readonly removed: number;
  readonly inserted: readonly string[];
}

/**
 * A script given as its lines (an editor's document; joined with `\n` they are the ASS text, a CRLF file's lines keep their
 * `\r`). `editsSince(id)` names the line edits that made this document from the earlier one with that `id`, oldest first, or
 * null when it does not know: then a small edit re-parses only the changed lines and the whole text is never joined again.
 */
export interface ScriptLines {
  readonly id: number;
  readonly lines: readonly string[];
  editsSince?(id: number): readonly LineEdit[] | null;
}

export const isScriptLines = (x: unknown): x is ScriptLines =>
  typeof x === 'object' && x !== null && Array.isArray((x as ScriptLines).lines) && typeof (x as ScriptLines).id === 'number';

/** Where the dialogue lines are: [Events] header line, the first line after the section, the line of each dialogue ordinal. */
export interface LineIndex {
  header: number;
  end: number;
  dialogue: Int32Array;
  /** The one Format of the section (null: more than one, or one after a dialogue line: no patching). */
  fields: string[] | null;
}

const keyOf = (line: string): string | null => splitKeyValue(line.endsWith('\r') ? line.slice(0, -1) : line)?.[0].toLowerCase() ?? null;
const SECTION = /^\s*\[/;
const EVENTS = /^\s*\[events\]\s*$/i;

export const lineIndexOf = (lines: readonly string[], script: ParsedScript): LineIndex | null => {
  const header = lines.findIndex((l) => EVENTS.test(l));
  if (header === -1) return null;
  let fields: string[] | null = /^v4\.00$/i.test(script.info.scriptType.trim()) ? V4_EVENT_FORMAT : V4P_EVENT_FORMAT;
  let formats = 0, end = lines.length;
  const dialogue: number[] = [];
  for (let n = header + 1; n < lines.length; n++) {
    if (SECTION.test(lines[n])) { end = n; break; }
    const k = keyOf(lines[n]);
    if (k === 'format') {
      formats++;
      fields = formats > 1 || dialogue.length > 0 ? null : parseFormat(splitKeyValue(lines[n].replace(/\r$/, ''))![1]);
    } else if (k === 'dialogue') dialogue.push(n);
  }
  return { header, end, dialogue: Int32Array.from(dialogue), fields };
};

/** The line range the edits changed together: old [from, oldEnd) became new [from, newEnd). */
export const changedRange = (edits: readonly LineEdit[]): { from: number; oldEnd: number; newEnd: number } | null => {
  let r: { from: number; oldEnd: number; newEnd: number } | null = null;
  for (const e of edits) {
    const end = e.from + e.removed;
    if (!r) { r = { from: e.from, oldEnd: end, newEnd: e.from + e.inserted.length }; continue; }
    r = { from: Math.min(r.from, e.from), oldEnd: r.oldEnd + Math.max(0, end - r.newEnd), newEnd: Math.max(r.newEnd, end) + e.inserted.length - e.removed };
  }
  return r;
};

/**
 * Like `patchScript`, for line documents: the edits only replaced dialogue lines of the [Events] section in place (same count,
 * same kind of line). Null otherwise (the caller parses the joined text). The index is unchanged by such an edit.
 */
export const patchLines = (
  index: LineIndex, prevScript: ParsedScript, prev: readonly string[], next: readonly string[], edits: readonly LineEdit[],
): ScriptPatch | null => {
  const r = changedRange(edits);
  if (!r) return { script: prevScript, added: [], swaps: new Map() };
  if (!index.fields || r.oldEnd - r.from !== r.newEnd - r.from || r.from <= index.header || r.oldEnd > index.end) return null;
  for (let n = r.from; n < r.oldEnd; n++) {
    const a = keyOf(prev[n]), b = keyOf(next[n]);
    if (a !== b || a === 'format' || SECTION.test(prev[n]) || SECTION.test(next[n])) return null;
  }
  let lo = 0, hi = index.dialogue.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (index.dialogue[m] < r.from) lo = m + 1; else hi = m; }
  let ordinal = lo;
  const events = prevScript.events.slice();
  const added: AssEvent[] = [];
  let swaps: Map<AssEvent, AssEvent> | null = new Map();
  const posOf = (i: number): number => {
    let a = 0, b = events.length;
    while (a < b) { const m = (a + b) >> 1; if (events[m].index < i) a = m + 1; else b = m; }
    return a;
  };
  for (let n = r.from; n < r.newEnd; n++) {
    const line = next[n].endsWith('\r') ? next[n].slice(0, -1) : next[n];
    if (keyOf(line) !== 'dialogue') continue;
    const i = ordinal++;
    if (prev[n] === next[n]) continue;
    const parsed = parseDialogue(index.fields, splitKeyValue(line)![1], i);
    const at = posOf(i);
    const had = at < events.length && events[at].index === i;
    if (typeof parsed === 'string') { if (had) { events.splice(at, 1); swaps = null; } continue; }
    if (had) {
      const old = events[at];
      if (swaps && old.start === parsed.start && old.end === parsed.end && old.layer === parsed.layer) swaps.set(old, parsed); else swaps = null;
      events[at] = parsed;
    } else { events.splice(at, 0, parsed); swaps = null; }
    added.push(parsed);
  }
  return { script: { ...prevScript, events }, added, swaps };
};
