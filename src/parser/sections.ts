export interface SourceLine {
  text: string;
  /** 1-based line number in the file. */
  lineNo: number;
}

export interface Section {
  /** Lower-cased section name without brackets, e.g. `"v4+ styles"`. */
  name: string;
  lines: SourceLine[];
}

/** Splits a script into sections. Handles BOM, CRLF/CR/LF, blank lines and `;` comments. */
export const splitSections = (input: string | readonly string[]): Section[] => {
  const sections: Section[] = [];
  let current: Section | null = null;
  const lines = typeof input === 'string' ? input.replace(/^﻿/, '').split(/\r\n|\r|\n/) : linesOf(input);
  lines.forEach((line, i) => {
    const t = line.trim();
    if (t === '' || t.startsWith(';')) return;
    const header = /^\[(.+)\]$/.exec(t);
    if (header) {
      current = { name: header[1].trim().toLowerCase(), lines: [] };
      sections.push(current);
      return;
    }
    if (current) current.lines.push({ text: line.replace(/^\s+/, ''), lineNo: i + 1 });
  });
  return sections;
};

/**
 * A line document's lines, as `text.split(/\r\n|\r|\n/)` of their join would give them, without joining: a line keeps its own
 * string (a substring of a joined 30 MB text would keep the whole text alive for as long as any event points into it).
 */
const linesOf = (input: readonly string[]): string[] => {
  const out: string[] = [];
  input.forEach((l, i) => {
    const line = i === 0 ? l.replace(/^\ufeff/, '') : l;
    if (line.indexOf('\r') < 0) { out.push(line); return; }
    const parts = line.split(/\r\n|\r/);
    // A trailing `\r` and the join's `\n` make one break: no empty line after it, except at the very end.
    if (i < input.length - 1 && line.endsWith('\r')) parts.pop();
    for (const p of parts) out.push(p);
  });
  return out;
};

/** `Key: value` => [key, value] (split at the first colon); null when there is no colon. */
export const splitKeyValue = (line: string): [string, string] | null => {
  const i = line.indexOf(':');
  return i === -1 ? null : [line.slice(0, i).trim(), line.slice(i + 1).replace(/^\s+/, '')];
};

/** `Format:` field list, trimmed and lower-cased. */
export const parseFormat = (value: string): string[] => value.split(',').map((f) => f.trim().toLowerCase());

/** Splits a record into `count` fields; the last field keeps any remaining commas (event Text). */
export const splitFields = (value: string, count: number): string[] => {
  const out: string[] = [];
  let rest = value;
  for (let i = 0; i < count - 1; i++) {
    const c = rest.indexOf(',');
    if (c === -1) break;
    out.push(rest.slice(0, c));
    rest = rest.slice(c + 1);
  }
  out.push(rest);
  return out;
};
