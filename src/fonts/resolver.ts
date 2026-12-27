import { hasAny, hasCp } from './coverage';
import { DEFAULT_RATIO } from './ratio';
import { quoteFamily, type FontProbe } from './probe';
import type { FontSourceKind, FontStatus } from './types';

/** A loaded face as the resolver sees it. Names are lower case. */
export interface PoolFace {
  id: string;
  /** Family registered with the browser (original case). */
  family: string;
  families: string[];
  fullNames: string[];
  weight: number;
  italic: boolean;
  boldFlag: boolean;
  ratio: number | null;
  source: FontSourceKind;
  /** Mapped code points (see `coverage.ts`), null when unknown. */
  coverage?: Uint32Array | null;
}

export interface Resolved {
  /** CSS `font-family` value. */
  family: string;
  /** CSS font-weight / italic to emit. */
  weight: number;
  italic: boolean;
  /** CSS font-size per `\fs` unit. */
  ratio: number;
  ratioSource: 'font-file' | 'canvas' | 'default';
  status: FontStatus;
  verified: boolean;
  mapped: boolean;
  syntheticBold: boolean;
  syntheticItalic: boolean;
  faceId: string | null;
}

export interface ResolveEnv {
  faces: readonly PoolFace[];
  /** Keys lower-cased. */
  fontMap: Readonly<Record<string, string>>;
  probe: FontProbe;
  /** Quoted CSS families of the host's fallback faces (see `fallbackFaces`), put after the generic family: the browser draws from them
   * only the glyphs the named font and the generic lack, as libass's system fallback would pick an installed font that has them. */
  tail?: string;
}

const PRIORITY: Record<FontSourceKind, number> = { user: 0, embedded: 1, provider: 2, local: 3 };

/** ASS name as written, minus surrounding spaces and the leading `@` (vertical writing). */
export const cleanName = (fn: string): string => fn.trim().replace(/^@/, '').replace(/^["']|["']$/g, '').trim();

/** ASS name => lookup key: cleaned and case-insensitive (like libass/Windows). */
export const normalizeName = (fn: string): string => cleanName(fn).toLowerCase();

/** `\b` => requested weight: 0 normal, 1/-1 bold, 100..900 explicit. */
export const wantedWeight = (b: number): number => (b === 0 ? 400 : b >= 100 && b <= 900 ? Math.round(b / 100) * 100 : 700);

/** Family names of a CSS `font-family` list, unquoted. */
export const cssFamilies = (list: string): string[] =>
  [...list.matchAll(/\s*(?:"([^"]*)"|'([^']*)'|([^,]+))\s*(?:,|$)/g)].map((m) => (m[1] ?? m[2] ?? m[3] ?? '').trim()).filter(Boolean);

/** Legacy helper kept for API compatibility: the plain (pool-less) CSS family for an ASS name. */
export const fontFamilyCss = (fn: string, fontMap: Record<string, string>): string => {
  const name = cleanName(fn);
  return fontMap[name] ?? `${quoteFamily(name)}, sans-serif`;
};

const score = (f: PoolFace, weight: number, italic: boolean): number =>
  (f.italic === italic ? 0 : 10000) + Math.abs(f.weight - weight) + PRIORITY[f.source] / 10;

/** `late` = the provider / local tier (consulted after `fontMap`), otherwise the user / embedded tier. */
const byName = (faces: readonly PoolFace[], key: string, late: boolean): { hits: PoolFace[]; viaFamily: boolean } | null => {
  const pool = faces.filter((f) => (f.source === 'local' || f.source === 'provider') === late);
  const fam = pool.filter((f) => f.families.includes(key));
  if (fam.length) return { hits: fam, viaFamily: true };
  const full = pool.filter((f) => f.fullNames.includes(key));
  return full.length ? { hits: full, viaFamily: false } : null;
};

const withTail = (css: string, tail?: string): string => (tail ? `${css}, ${tail}` : css);

const fromFace = (hit: { hits: PoolFace[]; viaFamily: boolean }, b: number, wantItalic: boolean, mapped: boolean, cssTail = 'sans-serif'): Resolved => {
  const want = wantedWeight(b);
  // A full-name / PostScript match names one exact face: keep its look, do not "un-bold" it.
  const f = [...hit.hits].sort((x, y) => score(x, want, wantItalic) - score(y, want, wantItalic))[0];
  const syntheticBold = !f.boldFlag && want > f.weight + 150 && (hit.viaFamily || b !== 0);
  const syntheticItalic = !f.italic && wantItalic;
  return {
    family: `${quoteFamily(f.family)}, ${cssTail}`,
    weight: syntheticBold ? want : f.weight,
    italic: f.italic || syntheticItalic,
    ratio: f.ratio ?? DEFAULT_RATIO,
    ratioSource: f.ratio === null ? 'default' : 'font-file',
    status: f.source, verified: true, mapped, syntheticBold, syntheticItalic, faceId: f.id,
  };
};

/**
 * ASS font name => rendering recipe. Order: loaded face (user > embedded) => `fontMap` => provider face (font library,
 * URL provider) => local-font face => installed system font => generic fallback (status `missing`).
 * Pure: all state comes in through `env`.
 */
export const resolveFont = (env: ResolveEnv, fn: string, b: number, italic: boolean): Resolved => {
  const key = normalizeName(fn);
  const tail = withTail('sans-serif', env.tail);
  const direct = byName(env.faces, key, false);
  if (direct) return fromFace(direct, b, italic, false, tail);
  const map = env.fontMap[key];
  if (map) {
    const names = cssFamilies(map);
    for (const n of names) {
      const hit = byName(env.faces, n.toLowerCase(), false) ?? byName(env.faces, n.toLowerCase(), true);
      if (hit) return fromFace(hit, b, italic, true, withTail(names.slice(1).map(quoteFamily).join(', ') || 'sans-serif', env.tail));
    }
    return external(env, withTail(map, env.tail), names, b, italic, true);
  }
  const local = byName(env.faces, key, true);
  if (local) return fromFace(local, b, italic, false, tail);
  const name = cleanName(fn);
  return external(env, `${quoteFamily(name)}, ${tail}`, [name], b, italic, false);
};

/** A family list the browser resolves itself: probe it, measure the face it lands on. */
const external = (env: ResolveEnv, css: string, names: string[], b: number, italic: boolean, mapped: boolean): Resolved => {
  const weight = wantedWeight(b);
  const answers = names.map((n) => env.probe.installed(n));
  const verified = answers.every((a) => a !== null);
  const installed = answers.some((a) => a === true);
  const measured = env.probe.ratio(css, weight, italic);
  return {
    family: css, weight, italic, mapped,
    ratio: measured ?? DEFAULT_RATIO,
    ratioSource: measured === null ? 'default' : 'canvas',
    status: !verified && !installed ? 'system' : installed ? 'system' : 'missing',
    verified: verified || installed,
    syntheticBold: false, syntheticItalic: false, faceId: null,
  };
};

/**
 * Host fallback faces: faces the host added itself (`addFonts`, source `user`) whose family the script never names. libass draws a
 * glyph the selected face lacks from the other faces of its family, then the player's default family, then a font the system picks
 * (`ass_fontselect.c: ass_font_select`); fonts the player was given but the script does not name (mpv's fonts directory, a host's
 * downloaded Noto) are what that last step reaches. Faces of a family the script names (another style's font) are not in it: libass
 * never borrows another style's font for a missing glyph. They stand in for a system font that has the writing system: they fill only
 * code points of a 256-code-point page the named face maps nothing of (kanji under a Latin font); a letter missing from a page the
 * face does have (a Turkish ğ in a font with only part of Latin Extended-A) is left to the system fallback, as libass leaves it.
 */
export const fallbackFaces = (faces: readonly PoolFace[], named: (family: string) => boolean): PoolFace[] =>
  faces.filter((f) => f.source === 'user' && !f.families.some(named));

/** Faces of the first family (in pool order) that maps `cp`. */
const firstFamily = (faces: readonly PoolFace[], cp: number): PoolFace[] => {
  const first = faces.find((f) => f.coverage && hasCp(f.coverage, cp));
  return first ? faces.filter((f) => f.family === first.family && f.coverage && hasCp(f.coverage, cp)) : [];
};

/**
 * libass glyph fallback (`ass_fontselect.c: ass_font_select`): a code point the resolved face does not map is looked up in the other
 * faces of the same family (any source), then in the host's fallback faces (see `fallbackFaces`); the browser's own system fallback
 * draws what neither has. The face found is sized by its own metrics (`ass_face_set_size` per face). Null when the primary covers the
 * code point, its coverage is unknown, or no such face maps it.
 */
export const resolveFallback = (
  faces: readonly PoolFace[], primaryId: string | null, cp: number, b: number, italic: boolean, extra: readonly PoolFace[] = [],
): Resolved | null => {
  if (primaryId === null) return null;
  const primary = faces.find((f) => f.id === primaryId);
  if (!primary?.coverage || hasCp(primary.coverage, cp)) return null;
  const same = faces.filter((f) => f.id !== primaryId && f.coverage && hasCp(f.coverage, cp) && f.families.some((n) => primary.families.includes(n)));
  const page = cp & ~0xff;
  const foreign = !hasAny(primary.coverage, page, page + 0xff);
  const hits = same.length ? same : foreign ? firstFamily(extra.filter((f) => f.id !== primaryId), cp) : [];
  if (!hits.length) return null;
  return fromFace({ hits, viaFamily: true }, b, italic, false);
};
