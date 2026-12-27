import type { FaceMetrics } from './types';

/** Fallback `\fs` to CSS font-size factor when no metrics are known (typical Arial-like ascent+descent ~ 1.11 em). */
export const DEFAULT_RATIO = 0.9;

const usable = (r: number): number | null => (Number.isFinite(r) && r > 0.05 && r < 20 ? r : null);

/**
 * CSS font-size per `\fs` unit for a face: `unitsPerEm / (ascent + descent)`.
 *
 * Source: libass `set_font_metrics` + `ass_face_set_size` (libass/ass_font.c, master as read on 2026-10-06).
 * libass overwrites FreeType's ascender/descender with OS/2 usWinAscent/usWinDescent (signed 16-bit, "mimicking GDI"),
 * then requests the size with FT_SIZE_REQUEST_TYPE_REAL_DIM, so (ascender - descender) == `\fs`.
 * Fallbacks, in libass order: FreeType's own values (hhea; OS/2 typo when hhea is empty), then OS/2 typo, then head bbox.
 */
export const sizeRatio = (m: FaceMetrics | null): number | null => {
  if (!m || m.unitsPerEm <= 0) return null;
  const sums = [
    m.winAscent + m.winDescent,
    m.hheaAscent - m.hheaDescent,
    m.typoAscent - m.typoDescent,
    m.bboxYMax - m.bboxYMin,
  ];
  const cell = sums.find((s) => s > 0);
  return cell === undefined ? null : usable(m.unitsPerEm / cell);
};

/**
 * `@font-face` metric overrides that make the browser use libass's vertical metrics: the ascent and descent of the same cell
 * `sizeRatio` sizes with, and no line gap. With them the CSS content area of a span at `fs * ratio` px is exactly `\fs` and the
 * baseline sits at `asc / (asc + desc)` of it, where libass puts it (`set_font_metrics`, `ass_face_set_size`). Without them the browser
 * places the baseline from hhea/typo metrics: a font whose OS/2 win metrics differ (Agbalumo: win 1200/600, hhea 1200/280) sat
 * 9 px low at 1080p in both the DOM and the canvas path. Empty when the metrics are unknown.
 */
export const metricOverrides = (m: FaceMetrics | null): Record<string, string> => {
  if (!m || m.unitsPerEm <= 0) return {};
  const pairs: Array<[number, number]> = [
    [m.winAscent, m.winDescent],
    [m.hheaAscent, -m.hheaDescent],
    [m.typoAscent, -m.typoDescent],
    [m.bboxYMax, -m.bboxYMin],
  ];
  const pick = pairs.find(([a, d]) => a + d > 0);
  if (!pick || usable(m.unitsPerEm / (pick[0] + pick[1])) === null) return {};
  const pct = (v: number): string => `${Math.round((v / m.unitsPerEm) * 1e6) / 1e4}%`;
  return { ascentOverride: pct(pick[0]), descentOverride: pct(pick[1]), lineGapOverride: '0%' };
};
