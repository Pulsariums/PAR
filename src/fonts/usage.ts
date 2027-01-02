import { evalStates, type PreparedLine } from '../anim/Prepared';
import { isDrawingOnlyText } from '../parser/drawingText';
import { findStyle } from '../parser/StyleParser';
import { findBlockOpen, unescapeText } from '../parser/textBlocks';
import type { AssEvent, AssStyle } from '../types/script';

import { cleanName, normalizeName } from './resolver';

export { isDrawingOnlyText };

export interface FontUse {
  /** First spelling in the script (without `@`). */
  name: string;
  /** Distinct (bold, italic) requests. */
  looks: Map<string, { b: number; i: boolean }>;
  styles: Set<string>;
  lines: Set<number>;
  /** Code points drawn with this font (whitespace and controls left out): what the "does the font have these glyphs" check needs. */
  chars: Set<number>;
}

/** Adds the visible code points of `text` (whitespace, controls and the soft-break marker are not glyphs). */
export const addChars = (into: Set<number>, text: string): void => {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp > 32 && cp !== 127 && !/\s/.test(ch)) into.add(cp);
  }
};

/**
 * Which fonts a script really needs: the font of every non-empty text fragment, evaluated at t = 0 with the same
 * folding the renderer uses (`\fn`, `\b`, `\i`, `\r<style>` included; `\fn` cannot be animated, so t = 0 is exact).
 * Drawings and whitespace-only fragments need no font. Keyed by normalized name.
 */
export const collectUsage = (lines: readonly PreparedLine[], styles: Map<string, AssStyle>): Map<string, FontUse> => {
  const out = new Map<string, FontUse>();
  for (const line of lines) {
    if (!line.event.fragments.some((f) => f.drawingScale === 0 && f.text.trim() !== '')) continue;
    const states = evalStates(line, 0, styles);
    line.event.fragments.forEach((frag, i) => {
      if (frag.drawingScale > 0 || frag.text.trim() === '') return;
      const st = states[i];
      const key = normalizeName(st.fn);
      let use = out.get(key);
      if (!use) out.set(key, (use = { name: cleanName(st.fn), looks: new Map(), styles: new Set(), lines: new Set(), chars: new Set() }));
      use.looks.set(`${st.b}|${st.i}`, { b: st.b, i: st.i });
      use.styles.add(st.style.name);
      use.lines.add(line.event.index);
      addChars(use.chars, frag.text);
    });
  }
  return out;
};

/** Fonts the STYLES name (no text scan): the starting set of a windowed script before any window has arrived. */
export const styleUsage = (styles: Map<string, AssStyle>): Map<string, FontUse> => {
  const out = new Map<string, FontUse>();
  for (const s of styles.values()) {
    const key = normalizeName(s.fontName);
    const use = out.get(key) ?? { name: cleanName(s.fontName), looks: new Map(), styles: new Set(), lines: new Set(), chars: new Set() };
    use.looks.set(`${s.bold}|${s.italic}`, { b: s.bold, i: s.italic });
    use.styles.add(s.name);
    out.set(key, use);
  }
  return out;
};

/**
 * Windowed scripts: folds the fonts of a newly loaded window into the known set and forgets the event indexes of evicted
 * events (so per-font line sets stay as small as the window). Returns whether anything the renderer cares about is new.
 */
export const mergeUsage = (into: Map<string, FontUse>, add: Map<string, FontUse>, removed: readonly number[] = []): boolean => {
  let changed = false;
  for (const u of into.values()) for (const i of removed) u.lines.delete(i);
  for (const [k, u] of add) {
    const t = into.get(k);
    if (!t) { into.set(k, u); changed = true; continue; }
    for (const [lk, l] of u.looks) if (!t.looks.has(lk)) { t.looks.set(lk, l); changed = true; }
    for (const s of u.styles) t.styles.add(s);
    for (const c of u.chars) if (!t.chars.has(c)) { t.chars.add(c); changed = true; }
    u.lines.forEach((i) => t.lines.add(i));
  }
  return changed;
};

/** Tags that change the font, the look or start a drawing (`\fn`, `\r`, `\b<n>`, `\i<n>`, `\p<n>`): a line without them draws its text in its style's font. */
const LOOK_TAG = /\\(?:fn|r|[bip]-?\d)/;

/**
 * `collectUsage` for a large script without parsing every line's override tags (see `parseDialogue`): a line whose text has no
 * tag that changes the font, the look or starts a drawing is drawn in its style's font and look, so only its plain text is read;
 * the others are folded exactly as `collectUsage` folds them. Same result, a fraction of the work on 100 000-line typeset files.
 */
export const scanUsage = (events: Iterable<AssEvent>, styles: Map<string, AssStyle>): Map<string, FontUse> => {
  const out = new Map<string, FontUse>();
  const add = (fn: string, b: number, i: boolean, style: string, index: number, text: string): void => {
    const key = normalizeName(fn);
    let use = out.get(key);
    if (!use) out.set(key, (use = { name: cleanName(fn), looks: new Map(), styles: new Set(), lines: new Set(), chars: new Set() }));
    use.looks.set(`${b}|${i}`, { b, i });
    use.styles.add(style);
    use.lines.add(index);
    addChars(use.chars, text);
  };
  for (const ev of events) {
    const style = findStyle(styles, ev.style);
    if (ev.text.includes('\\p') && isDrawingOnlyText(ev.text)) continue;
    if (LOOK_TAG.test(ev.text)) {
      if (!ev.fragments.some((f) => f.drawingScale === 0 && f.text.trim() !== '')) continue;
      const states = evalStates({ event: ev, style, durationMs: Math.max(0, Math.round((ev.end - ev.start) * 1000)) } as PreparedLine, 0, styles);
      ev.fragments.forEach((frag, k) => {
        if (frag.drawingScale > 0 || frag.text.trim() === '') return;
        const st = states[k];
        add(st.fn, st.b, st.i, st.style.name, ev.index, frag.text);
      });
      continue;
    }
    let plain = '';
    for (let pos = 0; pos < ev.text.length;) {
      const open = findBlockOpen(ev.text, pos);
      const close = open === -1 ? -1 : ev.text.indexOf('}', open + 1);
      if (close === -1) { plain += ev.text.slice(pos); break; }
      plain += ev.text.slice(pos, open);
      pos = close + 1;
    }
    const text = unescapeText(plain);
    if (text.trim() === '') continue;
    add(style.fontName, style.bold, style.italic, style.name, ev.index, text);
  }
  return out;
};
