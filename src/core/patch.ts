import { parseDialogue, V4_EVENT_FORMAT, V4P_EVENT_FORMAT } from '../parser/EventParser';
import { parseFormat, splitKeyValue } from '../parser/sections';
import type { AssEvent, ParsedScript } from '../types/script';

/** The events that a patch replaced and the ones it parsed in their place. */
export interface ScriptPatch {
  script: ParsedScript;
  added: AssEvent[];
}

/** Lines of `text` in [from, to): start offsets. */
const lineStarts = (text: string, from: number, to: number): number[] => {
  const out: number[] = [];
  for (let at = from; at < to;) {
    out.push(at);
    const nl = text.indexOf('\n', at);
    if (nl === -1) break;
    at = nl + 1;
  }
  return out;
};

const keyOf = (line: string): string | null => splitKeyValue(line)?.[0].toLowerCase() ?? null;

/**
 * A new text that differs from the previous one only inside some `Dialogue:` lines of the [Events] section (an editor
 * changing a line's text or times): the other events keep their objects (and so their prepared lines and sprites) and only
 * the changed lines are parsed. Null when the change touches anything else (a header, a style, a Format line, added or
 * removed lines): the caller parses the whole text. The result equals `parseScript(next)`, apart from warnings.
 */
export const patchScript = (prev: string, prevScript: ParsedScript, next: string): ScriptPatch | null => {
  if (prev === next) return { script: prevScript, added: [] };
  const n = Math.min(prev.length, next.length);
  let p = 0;
  while (p < n && prev.charCodeAt(p) === next.charCodeAt(p)) p++;
  let q = 0;
  while (q < n - p && prev.charCodeAt(prev.length - 1 - q) === next.charCodeAt(next.length - 1 - q)) q++;
  // Whole lines around the change.
  const ls = prev.lastIndexOf('\n', p - 1) + 1;
  const oldEnd = prev.indexOf('\n', prev.length - q);
  const newEnd = next.indexOf('\n', next.length - q);
  const oldSeg = prev.slice(ls, oldEnd === -1 ? prev.length : oldEnd);
  const newSeg = next.slice(ls, newEnd === -1 ? next.length : newEnd);
  if (oldSeg.includes('[') && /^\s*\[/m.test(oldSeg)) return null;
  if (newSeg.includes('[') && /^\s*\[/m.test(newSeg)) return null;
  const ev = prev.lastIndexOf('\n[Events]', ls);
  if (ev === -1 || prev.indexOf('\n[', ev + 1) !== -1 && prev.indexOf('\n[', ev + 1) < ls) return null;
  const oldLines = oldSeg.split('\n');
  const newLines = newSeg.split('\n');
  if (oldLines.length !== newLines.length) return null;
  for (let i = 0; i < oldLines.length; i++) {
    const a = keyOf(oldLines[i].replace(/\r$/, '')), b = keyOf(newLines[i].replace(/\r$/, ''));
    if (a !== b || a === 'format') return null;
  }
  // Format and Dialogue ordinal at the change: one scan of the section head.
  let fields = /^v4\.00$/i.test(prevScript.info.scriptType.trim()) ? V4_EVENT_FORMAT : V4P_EVENT_FORMAT;
  let ordinal = 0;
  for (const at of lineStarts(prev, ev + 1, ls)) {
    const nl = prev.indexOf('\n', at);
    const line = prev.slice(at, nl === -1 || nl > ls ? ls : nl);
    const k = keyOf(line);
    if (k === 'format') fields = parseFormat(splitKeyValue(line)![1]);
    else if (k === 'dialogue') ordinal++;
  }
  const events = prevScript.events.slice();
  const added: AssEvent[] = [];
  const posOf = (index: number): number => {
    let lo = 0, hi = events.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (events[m].index < index) lo = m + 1; else hi = m; }
    return lo;
  };
  for (let i = 0; i < newLines.length; i++) {
    const line = newLines[i].replace(/\r$/, '');
    if (keyOf(line) !== 'dialogue') continue;
    const index = ordinal++;
    if (oldLines[i] === newLines[i]) continue;
    const parsed = parseDialogue(fields, splitKeyValue(line)![1], index);
    const at = posOf(index);
    const had = at < events.length && events[at].index === index;
    if (typeof parsed === 'string') { if (had) events.splice(at, 1); continue; }
    if (had) events[at] = parsed; else events.splice(at, 0, parsed);
    added.push(parsed);
  }
  return { script: { ...prevScript, events }, added };
};
