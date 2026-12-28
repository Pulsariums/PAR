import type { Resolved } from './resolver';

/** Weight and italic as one exact number when the weight is a plain integer (it nearly always is: 0, 1 or 100..900). */
const styleKey = (bold: number, italic: boolean): number | null =>
  Number.isInteger(bold) && bold >= 0 && bold < 2 ** 20 ? bold * 2 + (italic ? 1 : 0) : null;

const cpKey = (cp: number, bold: number, italic: boolean): number | string => {
  const s = styleKey(bold, italic);
  return s !== null && Number.isInteger(cp) && cp >= 0 && cp < 2 ** 21 ? cp * 2 ** 21 + s : `${cp}\0${bold}\0${italic}`;
};

/** Past this many fallback answers the whole fallback table starts over (a script cycling through many scripts and faces). */
const FALLBACK_LIMIT = 20000;

/**
 * The font lookups a frame repeats for every sprite: face resolution by (family, weight, italic) and glyph fallback by
 * (face, code point, weight, italic). Nested maps with number keys, so a lookup builds no key string (a frame-by-frame ending
 * asked several thousand times per frame, and building and hashing those strings was most of the lookup's cost).
 */
export class FontLookups {
  private readonly faces = new Map<string, Map<number | string, Resolved>>();
  private readonly fallbacks = new Map<string, Map<number | string, Resolved | null>>();
  private fallbackCount = 0;

  private faceMap(fn: string): Map<number | string, Resolved> {
    let m = this.faces.get(fn);
    if (!m) this.faces.set(fn, (m = new Map()));
    return m;
  }

  private fallbackMap(faceId: string): Map<number | string, Resolved | null> {
    let m = this.fallbacks.get(faceId);
    if (!m) this.fallbacks.set(faceId, (m = new Map()));
    return m;
  }

  getFace(fn: string, bold: number, italic: boolean): Resolved | undefined {
    return this.faces.get(fn)?.get(styleKey(bold, italic) ?? `${bold}\0${italic}`);
  }

  setFace(fn: string, bold: number, italic: boolean, r: Resolved): Resolved {
    this.faceMap(fn).set(styleKey(bold, italic) ?? `${bold}\0${italic}`, r);
    return r;
  }

  /** undefined = not asked yet; null = the face itself draws it. */
  getFallback(faceId: string, cp: number, bold: number, italic: boolean): Resolved | null | undefined {
    return this.fallbacks.get(faceId)?.get(cpKey(cp, bold, italic));
  }

  setFallback(faceId: string, cp: number, bold: number, italic: boolean, r: Resolved | null): Resolved | null {
    if (this.fallbackCount >= FALLBACK_LIMIT) { this.fallbacks.clear(); this.fallbackCount = 0; }
    this.fallbackMap(faceId).set(cpKey(cp, bold, italic), r);
    this.fallbackCount++;
    return r;
  }

  clear(): void {
    this.faces.clear();
    this.fallbacks.clear();
    this.fallbackCount = 0;
  }
}
