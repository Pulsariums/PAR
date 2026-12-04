import { parseTime } from '../parser/TimeParser';
import type { AssEvent, CueSettings } from '../types/script';

import { cueEvent, type Cue } from './vtt';

const TTS = 'http://www.w3.org/ns/ttml#styling';
const TTP = 'http://www.w3.org/ns/ttml#parameter';

/** The presentation state a cue / span adds on top of its parent. */
interface TtsState {
  color?: string;
  font?: string;
  size?: string;
  align?: string;
  outline?: string;
  bold?: string;
}

interface Region {
  origin?: string;
  extent?: string;
  displayAlign?: string;
}

const ATTRS = [
  ['color', 'color'],
  ['font', 'fontFamily'],
  ['size', 'fontSize'],
  ['align', 'textAlign'],
  ['outline', 'textOutline'],
  ['bold', 'fontWeight'],
] as const;

/** Reads `tts:x`, the `{ns}x` form and a bare `x` (some writers drop the prefix). */
const readAttr = (el: Element, name: string): string | undefined => {
  for (const v of [el.getAttribute(`tts:${name}`), el.getAttributeNS(TTS, name), el.getAttribute(name)]) {
    if (v !== null && v.trim() !== '') return v.trim();
  }
  return undefined;
};

const readState = (el: Element): TtsState => {
  const out: TtsState = {};
  for (const [key, name] of ATTRS) {
    const value = readAttr(el, name);
    if (value !== undefined) out[key] = value;
  }
  return out;
};

/** `style="s1 s2"` references first, then the element's own attributes. */
const resolve = (el: Element, styles: Map<string, TtsState>, base: TtsState): TtsState => {
  const out: TtsState = { ...base };
  const ref = el.getAttribute('style');
  if (ref !== null) {
    for (const id of ref.trim().split(/\s+/)) {
      const st = styles.get(id);
      if (st !== undefined) Object.assign(out, st);
    }
  }
  return Object.assign(out, readState(el));
};

/** TTML color => ASS primary color (`#RRGGBB` => `&HBBGGRR&`). Named / rgb() colors are ignored. */
const assColor = (css: string): string | null => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(css.trim());
  if (!m) return null;
  const h = m[1] ?? '';
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
  return `&H${full.slice(4, 6)}${full.slice(2, 4)}${full.slice(0, 2)}&`;
};

/** Percentages are relative to the ASS text style (64 at 1080p); an absolute size becomes `\fs`. */
const assSize = (css: string, base = 64): string | null => {
  const v = css.trim();
  const pct = /^([\d.]+)%$/.exec(v);
  if (pct !== null) {
    const n = Number(pct[1]);
    return Number.isFinite(n) && n > 0 ? `\\fs${Math.max(1, Math.round((base * n) / 100))}` : null;
  }
  const n = parseFloat(v);
  return Number.isFinite(n) && n > 0 ? `\\fs${n}` : null;
};

/** `#RRGGBB 4px 0px` => `\3c&HBBGGRR&\bord4` (the blur value has no exact ASS equivalent). */
const assOutline = (css: string): string | null => {
  const parts = css.trim().split(/\s+/);
  let out = '';
  const color = parts[0] === undefined ? null : assColor(parts[0]);
  if (color !== null) out += `\\3c${color}`;
  const thickness = parseFloat(parts[1] ?? '');
  if (Number.isFinite(thickness) && thickness > 0) out += `\\bord${thickness}`;
  const blur = parseFloat(parts[2] ?? '');
  if (Number.isFinite(blur) && blur > 0) out += '\\be1';
  return out === '' ? null : out;
};

const isBold = (v: string): boolean => /^(bold|bolder|[6-9]00)$/i.test(v.trim());

const ALIGN: Record<string, number> = { left: 1, start: 1, center: 2, middle: 2, right: 3, end: 3 };

const anTag = (align: string | undefined): string | null => {
  if (align === undefined) return null;
  const n = ALIGN[align.toLowerCase()];
  return n === undefined ? null : `\\an${n}`;
};

/** Region percentage (`50%`) or length (`960px` / `960`) => pixels on the 1920x1080 ASS canvas. */
const toPx = (raw: string | undefined, total: number): number | null => {
  if (raw === undefined) return null;
  const v = raw.trim();
  const pct = /^([\d.]+)%$/.exec(v);
  if (pct !== null) {
    const n = Number(pct[1]);
    return Number.isFinite(n) ? (n / 100) * total : null;
  }
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

/** Region `origin` + `extent` + `displayAlign` => `\anN\pos(x,y)`; null when the cue has no origin. */
const positionTag = (settings: CueSettings, align: string | undefined): string | null => {
  if (settings.origin === undefined) return null;
  const [oxRaw, oyRaw] = settings.origin.trim().split(/\s+/);
  const ox = toPx(oxRaw, 1920);
  const oy = toPx(oyRaw, 1080);
  if (ox === null || oy === null) return null;
  const [ewRaw, ehRaw] = (settings.extent ?? '100% 100%').trim().split(/\s+/);
  const ew = toPx(ewRaw, 1920) ?? 1920;
  const eh = toPx(ehRaw, 1080) ?? 0;
  const d = (settings.displayAlign ?? 'after').toLowerCase();
  const h = ALIGN[(align ?? 'center').toLowerCase()] ?? 2;
  const anchor = d === 'before' ? 6 + h : d === 'center' ? 3 + h : h;
  const y = d === 'before' ? oy : d === 'center' ? oy + eh / 2 : oy + eh;
  return `\\an${anchor}\\pos(${Math.round(ox + ew / 2)},${Math.round(y)})`;
};

/** Opening tags for the properties a child changes, and the matching tags that restore the parent's values. */
const transition = (prev: TtsState, next: TtsState): { open: string; close: string } => {
  let open = '';
  let close = '';
  if (next.color !== prev.color && next.color !== undefined) {
    const colour = assColor(next.color);
    if (colour !== null) {
      open += `\\c${colour}`;
      const back = prev.color === undefined ? null : assColor(prev.color);
      close += back === null ? '\\c' : `\\c${back}`;
    }
  }
  if (next.font !== prev.font && next.font !== undefined) {
    open += `\\fn${next.font}`;
    close += prev.font === undefined ? '\\fn' : `\\fn${prev.font}`;
  }
  if (next.size !== prev.size && next.size !== undefined) {
    const size = assSize(next.size);
    if (size !== null) {
      open += size;
      const back = prev.size === undefined ? null : assSize(prev.size);
      close += back ?? '\\fs';
    }
  }
  if (next.outline !== prev.outline && next.outline !== undefined) {
    const outline = assOutline(next.outline);
    if (outline !== null) {
      open += outline;
      const back = prev.outline === undefined ? null : assOutline(prev.outline);
      close += back ?? '\\bord2.5\\3c&H000000&';
    }
  }
  if (next.bold !== prev.bold && next.bold !== undefined) {
    open += isBold(next.bold) ? '\\b1' : '\\b0';
    close += prev.bold !== undefined && isBold(prev.bold) ? '\\b1' : '\\b0';
  }
  return { open: open === '' ? '' : `{${open}}`, close: close === '' ? '' : `{${close}}` };
};

/** `HH:MM:SS.mmm`, `HH:MM:SS:frames` (needs `ttp:frameRate`), `123.4s`, `1:02.5`, `300ms`, `1.5h`, `2m`. */
const parseTtmlTime = (raw: string | null, fps: number): number => {
  if (raw === null) return NaN;
  const v = raw.trim();
  const offset = /^(\d+(?:\.\d+)?)(ms|h|m|s|f)$/i.exec(v);
  if (offset !== null) {
    const n = Number(offset[1]);
    switch (offset[2].toLowerCase()) {
      case 'ms': return n / 1000;
      case 's': return n;
      case 'm': return n * 60;
      case 'h': return n * 3600;
      case 'f': return fps > 0 ? n / fps : NaN;
      default: return NaN;
    }
  }
  const parts = v.split(':');
  if (parts.length === 4) {
    const [h, mi, s, f] = parts.map(Number);
    if (![h, mi, s, f].every(Number.isFinite)) return NaN;
    return (h ?? 0) * 3600 + (mi ?? 0) * 60 + (s ?? 0) + (fps > 0 ? (f ?? 0) / fps : 0);
  }
  return parseTime(v);
};

/** `ttp:frameRate` (with `ttp:frameRateMultiplier` when present), 0 when absent. */
const frameRateOf = (root: Element): number => {
  const raw = root.getAttribute('ttp:frameRate') ?? root.getAttributeNS(TTP, 'frameRate') ?? root.getAttribute('frameRate');
  const fps = raw === null ? 0 : Number(raw);
  if (!Number.isFinite(fps) || fps <= 0) return 0;
  const mult = root.getAttribute('ttp:frameRateMultiplier') ?? root.getAttributeNS(TTP, 'frameRateMultiplier');
  if (mult === null) return fps;
  const [n, d] = mult.trim().split(/\s+/).map(Number);
  return Number.isFinite(n) && Number.isFinite(d) && d !== 0 ? fps * ((n ?? 0) / (d ?? 1)) : fps;
};

const collectStyles = (doc: Document): Map<string, TtsState> => {
  const styles = new Map<string, TtsState>();
  for (const el of Array.from(doc.getElementsByTagNameNS('*', 'style'))) {
    const id = el.getAttribute('xml:id') ?? el.getAttribute('id');
    if (id !== null) styles.set(id, readState(el));
  }
  return styles;
};

const collectRegions = (doc: Document): Map<string, Region> => {
  const regions = new Map<string, Region>();
  for (const el of Array.from(doc.getElementsByTagNameNS('*', 'region'))) {
    const id = el.getAttribute('xml:id') ?? el.getAttribute('id');
    if (id === null) continue;
    const region: Region = {};
    const origin = readAttr(el, 'origin');
    const extent = readAttr(el, 'extent');
    const displayAlign = readAttr(el, 'displayAlign');
    if (origin !== undefined) region.origin = origin;
    if (extent !== undefined) region.extent = extent;
    if (displayAlign !== undefined) region.displayAlign = displayAlign;
    regions.set(id, region);
  }
  return regions;
};

/** Flattens `tt:span` / `tt:br`, wrapping each styled node in ASS override tags. */
const walk = (node: Node, prev: TtsState, styles: Map<string, TtsState>): string => {
  if (node.nodeType === 3) return (node.nodeValue ?? '').replace(/\s+/g, ' ');
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  if ((el.localName || el.nodeName).toLowerCase() === 'br') return '\\N';
  const next = resolve(el, styles, prev);
  let inner = '';
  el.childNodes.forEach((child) => { inner += walk(child, next, styles); });
  const tags = transition(prev, next);
  return tags.open === '' && tags.close === '' ? inner : `${tags.open}${inner}${tags.close}`;
};

/** Minimal XML node for the DOMParser-less path; only the readers used by `parseTtml` are implemented. */
interface XmlNode {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  localName: string;
  childNodes: XmlNode[];
  parent: XmlNode | null;
  attrs: Map<string, string>;
  getAttribute(name: string): string | null;
  getAttributeNS(ns: string, name: string): string | null;
  readonly parentElement: XmlNode | null;
  getElementsByTagNameNS(ns: string, name: string): XmlNode[];
}

const localNameOf = (name: string): string => name.slice(name.indexOf(':') + 1);

const xmlNode = (nodeType: number, name: string, value: string | null = null): XmlNode => ({
  nodeType,
  nodeName: name,
  nodeValue: value,
  localName: nodeType === 1 ? localNameOf(name) : '',
  childNodes: [],
  parent: null,
  attrs: new Map(),
  getAttribute(attr: string) { const v = this.attrs.get(attr); return v === undefined ? null : v; },
  getAttributeNS(_ns: string, attr: string) {
    const exact = this.attrs.get(attr);
    if (exact !== undefined) return exact;
    for (const [key, v] of this.attrs) if (key.endsWith(`:${attr}`)) return v;
    return null;
  },
  get parentElement() { return this.parent !== null && this.parent.nodeType === 1 ? this.parent : null; },
  getElementsByTagNameNS(_ns: string, tag: string) {
    const out: XmlNode[] = [];
    const visit = (cur: XmlNode): void => {
      for (const child of cur.childNodes) {
        if (child.nodeType !== 1) continue;
        if (child.localName === tag) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  },
});

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decodeXml = (s: string): string =>
  s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, body: string) => {
    if (body[0] !== '#') return XML_ENTITIES[body.toLowerCase()] ?? all;
    const hex = body[1] === 'x' || body[1] === 'X';
    const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

const findTagEnd = (src: string, from: number): number => {
  let quote = '';
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (quote !== '') { if (c === quote) quote = ''; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return i;
  }
  throw new Error('PAR: TTML is not well-formed XML');
};

const readAttrs = (raw: string, el: XmlNode): void => {
  const re = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (let m = re.exec(raw); m !== null; m = re.exec(raw)) {
    const name = m[1];
    if (name !== undefined) el.attrs.set(name, decodeXml(m[2] ?? m[3] ?? ''));
  }
};

/**
 * Dependency-free XML tokenizer + tree, used when `DOMParser` is missing (source Worker). Handles elements,
 * text, attributes, comments, CDATA and processing instructions; throws on malformed input.
 */
const parseXml = (xml: string): Document => {
  const doc = xmlNode(9, '#document');
  const stack: XmlNode[] = [doc];
  const src = xml.replace(/^\uFEFF/, '');
  const pushText = (text: string, decode: boolean): void => {
    if (text === '') return;
    stack[stack.length - 1]!.childNodes.push(xmlNode(3, '#text', decode ? decodeXml(text) : text));
  };
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) { pushText(src.slice(i), true); break; }
    if (lt > i) pushText(src.slice(i, lt), true);
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end === -1) throw new Error('PAR: TTML is not well-formed XML');
      i = end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      if (end === -1) throw new Error('PAR: TTML is not well-formed XML');
      pushText(src.slice(lt + 9, end), false);
      i = end + 3;
      continue;
    }
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      if (end === -1) throw new Error('PAR: TTML is not well-formed XML');
      i = end + 2;
      continue;
    }
    if (src.startsWith('<!', lt)) { i = findTagEnd(src, lt + 2) + 1; continue; }
    const end = findTagEnd(src, lt + 1);
    const raw = src.slice(lt + 1, end).trim();
    i = end + 1;
    if (raw.startsWith('/')) {
      const name = localNameOf(raw.slice(1).trim());
      if (name === 'br' && stack[stack.length - 1]?.localName !== 'br') continue;
      const top = stack.pop();
      if (top === undefined || stack.length === 0 || top.localName !== name) throw new Error('PAR: TTML is not well-formed XML');
      continue;
    }
    const self = raw.endsWith('/');
    const body = self ? raw.slice(0, -1) : raw;
    const at = body.search(/[\s/>]/);
    const name = (at === -1 ? body : body.slice(0, at)).trim();
    if (name === '') throw new Error('PAR: TTML is not well-formed XML');
    const el = xmlNode(1, name);
    readAttrs(at === -1 ? '' : body.slice(at), el);
    const parent = stack[stack.length - 1]!;
    el.parent = parent;
    parent.childNodes.push(el);
    if (!self && localNameOf(name) !== 'br') stack.push(el);
  }
  if (stack.length !== 1) throw new Error('PAR: TTML is not well-formed XML');
  const root = doc.childNodes.find((n) => n.nodeType === 1);
  if (root === undefined) throw new Error('PAR: TTML is not well-formed XML');
  return {
    documentElement: root,
    getElementsByTagNameNS: (_ns: string, name: string) => root.getElementsByTagNameNS('', name),
  } as unknown as Document;
};

/**
 * TTML / DFXP => events. `tt:p` timing (`begin`/`end`/`dur`), nested spans, `tt:br`, style references and active
 * `tts:color` / `tts:fontFamily` / `tts:fontSize` / `tts:fontWeight` / `tts:textOutline` / `tts:textAlign` are read;
 * a region's `origin` / `extent` / `displayAlign` become an ASS `\pos`. Uses `DOMParser` when present and falls
 * back to the small tokenizer above in a Worker.
 */
export const parseTtml = (xml: string): AssEvent[] => {
  const Parser = (globalThis as typeof globalThis & { DOMParser?: typeof DOMParser }).DOMParser;
  let doc: Document;
  if (Parser === undefined) {
    doc = parseXml(xml);
  } else {
    doc = new Parser().parseFromString(xml, 'application/xml');
    if (doc.documentElement.nodeName === 'parsererror' || doc.getElementsByTagNameNS('*', 'parsererror').length > 0) {
      throw new Error('PAR: TTML is not well-formed XML');
    }
  }
  const root = doc.documentElement;
  const fps = frameRateOf(root);
  const styles = collectStyles(doc);
  const regions = collectRegions(doc);
  const cues: Cue[] = [];

  for (const p of Array.from(doc.getElementsByTagNameNS('*', 'p'))) {
    const begin = p.getAttribute('begin');
    const start = begin === null ? 0 : parseTtmlTime(begin, fps);
    const endAttr = p.getAttribute('end');
    const dur = p.getAttribute('dur');
    let end = parseTtmlTime(endAttr, fps);
    if (!Number.isFinite(end) && dur !== null) {
      const d = parseTtmlTime(dur, fps);
      if (Number.isFinite(d)) end = start + d;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    let base: TtsState = {};
    const ancestors: Element[] = [];
    for (let el = p.parentElement; el !== null; el = el.parentElement) ancestors.unshift(el);
    for (const el of ancestors) base = resolve(el, styles, base);
    const state = resolve(p, styles, base);

    let inner = '';
    p.childNodes.forEach((child) => { inner += walk(child, state, styles); });
    const tags = transition({}, state);
    let body = `${tags.open}${inner}${tags.close}`.replace(/[ \t]*\\N[ \t]*/g, '\\N').trim();
    if (body === '') continue;

    const settings: CueSettings = {};
    if (state.align !== undefined) settings.align = state.align;
    let regionId = p.getAttribute('region');
    if (regionId === null) {
      // `tt:body` / `tt:div` set the default region; a `tt:p` without one uses it.
      for (let i = ancestors.length - 1; i >= 0 && regionId === null; i--) regionId = ancestors[i]!.getAttribute('region');
    }
    if (regionId !== null) {
      settings.region = regionId;
      const region = regions.get(regionId);
      if (region?.origin !== undefined) settings.origin = region.origin;
      if (region?.extent !== undefined) settings.extent = region.extent;
      if (region?.displayAlign !== undefined) settings.displayAlign = region.displayAlign;
    }
    const origin = readAttr(p, 'origin');
    if (origin !== undefined) settings.origin = origin;
    const positioned = positionTag(settings, state.align);
    if (positioned !== null) {
      body = `{${positioned}}${body}`;
    } else {
      const an = anTag(state.align);
      if (an !== null) body = `{${an}}${body}`;
    }
    cues.push({ start, end, text: body, settings });
  }
  return cues.map((cue, i) => cueEvent(cue, i));
};
