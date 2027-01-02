import { msOf } from '../core/time';
import { V4P_EVENT_FORMAT, V4_EVENT_FORMAT, parseDialogue, parseTimeRange } from '../parser/EventParser';
import { parseScript } from '../parser/ScriptParser';
import { parseFormat, splitKeyValue } from '../parser/sections';
import type { SourceScript, SubtitleSource } from '../source/types';
import type { AssEvent } from '../types/script';

const sectionOf = (line: string): string | null => {
  const t = line.trim();
  return t.startsWith('[') && t.endsWith(']') ? t.slice(1, -1).trim().toLowerCase() : null;
};

/** Lines of `text` one at a time (no split of the whole file: a 100 MB script is hundreds of thousands of lines). */
function* lines(text: string): Generator<string> {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < text.length) {
    let j = text.indexOf('\n', i);
    if (j < 0) j = text.length;
    yield text.slice(i, text[j - 1] === '\r' ? j - 1 : j);
    i = j + 1;
  }
}

export interface AssHead {
  script: SourceScript;
  /** Event `Format:` fields (lower case). */
  fields: string[];
}

/** Everything but the Dialogue lines: `[Script Info]`, styles and the event format. Embedded fonts and graphics are skipped. */
export const readHead = (text: string): AssHead => {
  const keep: string[] = [];
  let sec = '';
  let format: string | null = null;
  for (const l of lines(text)) {
    const s = sectionOf(l);
    if (s !== null) { sec = s; if (s !== 'fonts' && s !== 'graphics' && s !== 'events') keep.push(l); continue; }
    if (sec === 'fonts' || sec === 'graphics') continue;
    if (sec !== 'events') { keep.push(l); continue; }
    const kv = splitKeyValue(l.trimStart());
    if (kv && kv[0].toLowerCase() === 'format' && format === null) { format = kv[1]; break; }
  }
  const parsed = parseScript(keep.join('\n'));
  const ssa = /^v4\.00$/i.test(parsed.info.scriptType.trim());
  return { script: { info: parsed.info, styles: parsed.styles, warnings: parsed.warnings }, fields: format ? parseFormat(format) : ssa ? V4_EVENT_FORMAT : V4P_EVENT_FORMAT };
};

/** A Dialogue line as the event `parseScript` would give it (same `index`), plus the raw line. Comments and other lines are skipped. */
export function* dialogues(text: string, fields: string[]): Generator<{ ev: AssEvent; line: string }> {
  let sec = '';
  let n = 0;
  for (const l of lines(text)) {
    const s = sectionOf(l);
    if (s !== null) { sec = s; continue; }
    if (sec !== 'events') continue;
    const t = l.trimStart();
    if (t.charCodeAt(0) !== 68 /* D */ || !/^dialogue\s*:/i.test(t)) continue;
    const kv = splitKeyValue(t);
    if (!kv) continue;
    const ev = parseDialogue(fields, kv[1], n++);
    if (typeof ev !== 'string') yield { ev, line: t };
  }
}

/**
 * Start/end milliseconds of standard `Layer, Start, End, ...` Dialogue lines without parsing the other fields or text.
 * Used by the visibility-only analysis of huge scripts (the bench only needs the dense seconds; 642k parseDialogue calls
 * cost seconds).
 */
export function* dialogueTimes(text: string): Generator<{ startMs: number; endMs: number }> {
  let sec = '';
  const key = 'dialogue';
  const n = text.length;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < n) {
    let j = text.indexOf('\n', i);
    if (j < 0) j = n;
    let lineEnd = j;
    if (lineEnd > i && text.charCodeAt(lineEnd - 1) === 13) lineEnd--;
    let p = i;
    while (p < lineEnd && text.charCodeAt(p) <= 32) p++;
    if (p < lineEnd) {
      const c0 = text.charCodeAt(p);
      if (c0 === 91 /* [ */) {
        let e = lineEnd - 1;
        while (e > p && text.charCodeAt(e) <= 32) e--;
        if (text.charCodeAt(e) === 93 /* ] */) sec = text.slice(p + 1, e).trim().toLowerCase();
      } else if (sec === 'events' && lineEnd - p >= 9) {
        let ok = true;
        for (let k = 0; k < 8; k++) if ((text.charCodeAt(p + k) | 32) !== key.charCodeAt(k)) { ok = false; break; }
        if (ok) {
          let q = p + 8;
          while (q < lineEnd && text.charCodeAt(q) <= 32) q++;
          if (text.charCodeAt(q) === 58) {
            q++;
            const a = text.indexOf(',', q);
            if (a >= 0 && a < lineEnd) {
              const b = text.indexOf(',', a + 1);
              if (b >= 0 && b < lineEnd) {
                const c = text.indexOf(',', b + 1);
                if (c >= 0 && c <= lineEnd) {
                  const start = parseTimeRange(text, a + 1, b);
                  const end = parseTimeRange(text, b + 1, c);
                  if (Number.isFinite(start) && Number.isFinite(end)) yield { startMs: Math.round(start * 1000), endMs: Math.round(end * 1000) };
                }
              }
            }
          }
        }
      }
    }
    i = j + 1;
  }
}

/** Events of a source whose start lies in each window of `step` seconds, so events that span windows are seen once. */
export async function* windows(source: SubtitleSource, step: number, signal?: AbortSignal): AsyncGenerator<AssEvent> {
  for (let t0 = 0; t0 < source.duration + step; t0 += step) {
    if (signal?.aborted) return;
    const a = msOf(t0), b = msOf(t0 + step);
    for (const ev of await source.readWindow(t0, t0 + step, signal)) {
      const s = msOf(ev.start);
      if (s >= a && s < b) yield ev;
    }
  }
}
