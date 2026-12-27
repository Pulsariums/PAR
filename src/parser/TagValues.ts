/** Pure tag value parsers. Invalid value => null ("revert to style"). */
const NUM_RE = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/i;

/** Like a `strtod` prefix: "40abc" => 40, "" / "abc" => null. */
export const parseNum = (s: string): number | null => {
  const m = NUM_RE.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
};

/** `\i \u \s`: only 0 and 1 are valid (libass); anything else reverts to the style value (null). */
export const parseFlag = (s: string): 0 | 1 | null => {
  const n = parseNum(s);
  return n === 0 || n === 1 ? n : null;
};

/** `\b`: valid values are 0, 1 and >= 100 (libass); anything else reverts to the style value (null). */
export const parseBold = (s: string): number | null => {
  const n = parseNum(s);
  return n !== null && (n === 0 || n === 1 || n >= 100) ? n : null;
};

/** `\fn` argument: empty or `0` means the style font (null). */
export const parseFontName = (s: string): string | null => {
  const t = s.trim().replace(/^["']|["']$/g, '').trim();
  return t === '' || t === '0' ? null : t;
};

/** Splits on top-level commas (nested parentheses are kept intact). */
export const splitArgs = (s: string): string[] => {
  // Most arguments have no comma (a drawing clip, a single value): no scan, no copies.
  if (s.indexOf(',') === -1) return [s.trim()];
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 40) depth++; // (
    else if (c === 41) depth--; // )
    else if (c === 44 && depth === 0) { out.push(s.slice(from, i).trim()); from = i + 1; } // ,
  }
  out.push(s.slice(from).trim());
  return out;
};

/** All-numeric argument list; null when any argument is not a number. */
export const parseNumList = (s: string): number[] | null => {
  const nums = splitArgs(s).map((a) => (a === '' ? null : parseNum(a)));
  return nums.every((n) => n !== null) ? (nums as number[]) : null;
};

/** Hex value after an optional `&H` / `H` prefix; null when there are no hex digits. */
export const parseHex = (s: string): number | null => {
  const m = /^\s*&?H?([0-9a-f]+)/i.exec(s);
  if (!m) return null;
  const v = parseInt(m[1].slice(-8), 16);
  return Number.isFinite(v) ? v >>> 0 : null;
};

const INT32_MAX = 0x7fffffff, INT32_MIN = -0x80000000;
/**
 * libass `parse_color_tag` / `parse_alpha_tag`: every leading `&` and upper-case `H` is skipped (so `&&HFE3205&&` and `&HH..`
 * work), then `strtoll(str, 16)` (leading blanks, a sign and `0x` allowed) clamped to int32. No digits => 0, never "ignored".
 */
export const libassHex = (s: string): number => {
  let i = 0;
  while (i < s.length && (s[i] === '&' || s[i] === 'H')) i++;
  const m = /^[ \t\n\v\f\r]*([+-]?)(?:0[xX](?=[0-9a-fA-F]))?([0-9a-fA-F]*)/.exec(s.slice(i))!;
  const digits = m[2].replace(/^0+(?=.)/, '');
  if (digits === '') return 0;
  let v = digits.length > 9 ? Infinity : parseInt(digits, 16);
  if (m[1] === '-') v = -v;
  return Math.max(INT32_MIN, Math.min(INT32_MAX, v));
};

/** Colour tag `&HBBGGRR&` => 0xBBGGRR, exactly as libass reads it (alpha byte dropped). Empty argument => null (style). */
export const parseColorTag = (s: string): number | null => (s.trim() === '' ? null : (libassHex(s) >>> 0) & 0xffffff);

/** Alpha tag `&HAA&` => 0..255 (libass: low byte of the clamped value). Empty argument => null (style). */
export const parseAlphaTag = (s: string): number | null => (s.trim() === '' ? null : (libassHex(s) >>> 0) & 0xff);

/**
 * `\alpha`: libass sets all four alphas to the low byte of the value (`&HAABBGGRR&` is not split per colour). Empty => null.
 */
export const parseAlphaBytes = (s: string): { a1: number; a2: number; a3: number; a4: number } | null => {
  const a = parseAlphaTag(s);
  return a === null ? null : { a1: a, a2: a, a3: a, a4: a };
};

/** Style colour field: `&HAABBGGRR` (hex) or a decimal integer (SSA). */
export const parseStyleColour = (s: string): { colour: number; alpha: number } | null => {
  const t = s.trim();
  let v: number | null;
  if (/^&?H/i.test(t)) v = parseHex(t);
  else {
    const n = parseInt(t, 10);
    v = Number.isFinite(n) ? n >>> 0 : null;
  }
  return v === null ? null : { colour: v & 0xffffff, alpha: (v >>> 24) & 0xff };
};

/** Legacy SSA alignment (`\a`: 1-3 bottom, 5-7 top, 9-11 middle) => numpad. Invalid => null. */
export const legacyToNumpad = (a: number): number | null => {
  if (!Number.isInteger(a) || a < 1 || a > 11) return null;
  const h = a & 3;
  if (h === 0) return null;
  return h + (a & 4 ? 6 : a & 8 ? 3 : 0);
};
