import { DEFAULT_STYLE } from '../../../src/parser/StyleParser';
import type { AssEvent } from '../../../src/types/script';

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Seconds => ASS `H:MM:SS.cc` (centiseconds, rounded). */
export const assTime = (seconds: number): string => {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${pad2(m)}:${pad2(s)}.${pad2(cs % 100)}`;
};

/** `0xBBGGRR` => ASS `&H00BBGGRR`. */
const colour = (c: number): string => `&H00${(c & 0xffffff).toString(16).toUpperCase().padStart(6, '0')}`;

/** The `Style: Default,...` record built from the parser's `DEFAULT_STYLE` (the same style the parsers leave events in). */
const styleLine = (): string => {
  const s = DEFAULT_STYLE;
  return [
    'Default', s.fontName, s.fontSize, colour(s.primaryColour), colour(s.secondaryColour), colour(s.outlineColour), colour(s.backColour),
    s.bold, s.italic ? 1 : 0, s.underline ? 1 : 0, s.strikeOut ? 1 : 0,
    s.scaleX, s.scaleY, s.spacing, s.angle, s.borderStyle, s.outline, s.shadow, s.alignment,
    s.marginL, s.marginR, s.marginV, s.encoding,
  ].join(',');
};

const HEADER = `[Script Info]
ScriptType: v4.00+
PlayResX: 384
PlayResY: 288
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: `;

/** `AssEvent[]` (from `parseVtt` / `parseTtml`) => a complete ASS script with the `Default` style. */
export const eventsToAss = (events: readonly AssEvent[]): string => {
  const lines = events.map((e) => {
    const text = e.text.replace(/[\r\n]+/g, '\\N');
    return `Dialogue: ${e.layer},${assTime(e.start)},${assTime(e.end)},${e.style || 'Default'},${e.name},${e.marginL},${e.marginR},${e.marginV},${e.effect},${text}`;
  });
  return `${HEADER}${styleLine()}\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${lines.join('\n')}\n`;
};
