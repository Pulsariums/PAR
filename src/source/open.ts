import { sniff, type SniffKind } from '../format/open';
import { parseTtml } from '../format/ttml';
import { parseVtt } from '../format/vtt';
import { parseScript } from '../parser/ScriptParser';
import { DEFAULT_STYLE } from '../parser/StyleParser';
import type { AssEvent } from '../types/script';
import { fromAssFile, type FileSourceOptions } from './fromFile';
import { fromAssText } from './fromText';
import { fromPar, fromXpar } from './fromXpar';
import type { SourceScript, SubtitleSource } from './types';
import { filterWindow } from './window';

/**
 * Any kind `sniff` can report apart from `unknown`: the ASS/SSA text, the three container/file kinds and the
 * text formats the source adapters parse (WebVTT, SRT, TTML).
 */
export type SourceKind = Exclude<SniffKind, 'unknown'>;

/** Formats with no ASS header use an explicit 16:9 canvas (so `resolveLayout` does not fall back to 1920x1080 with a tiny style). */
const BASE_INFO = parseScript('[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nScaledBorderAndShadow: yes\n').info;
/** Readable at 1920x1080 for WebVTT / SRT / TTML. `DEFAULT_STYLE` itself is untouched. */
const TEXT_STYLE = { ...DEFAULT_STYLE, name: 'Default', fontSize: 64, outline: 2.5, shadow: 1.5, marginL: 60, marginR: 60, marginV: 45 };
const baseScript = (): SourceScript => ({ info: BASE_INFO, styles: new Map([['Default', { ...TEXT_STYLE }]]), warnings: [] });

/** A whole-file cue list served through the window contract (same shape as `fromAssText`). */
const fromCues = (kind: string, events: AssEvent[], bytes: number): SubtitleSource => ({
  kind,
  script: baseScript(),
  duration: events.reduce((m, e) => Math.max(m, e.end), 0),
  eventCount: events.length,
  readWindow: async (t0, t1, _signal, opts) => filterWindow(events, t0, t1, opts?.minStartMs),
  fontSection: async () => null,
  stats: () => ({ bytesRead: bytes, decodeMs: 0 }),
});

/** What a Blob is, from its first bytes (ass | vtt | srt | ttml | xpar | par | unknown). */
export const sniffBlob = async (blob: Blob): Promise<SniffKind> =>
  sniff(new Uint8Array(await blob.slice(0, 4096).arrayBuffer())).kind;

/**
 * Opens any supported input on the CURRENT thread: a string (ASS text), or a Blob / File that is an ASS file, a
 * WebVTT / SRT / TTML file, an `.xpar` or a `.par` (sniffed from the content, not the name). Use
 * `openSourceInWorker` to keep decoding off the main thread.
 */
export const openSource = async (input: string | Blob, opts: FileSourceOptions & { kind?: SourceKind } = {}): Promise<SubtitleSource> => {
  if (typeof input === 'string') return fromAssText(input);
  // `sniffBlob` and `opts.kind` cover every non-unknown kind; the text kinds go to the parsers below.
  const kind = opts.kind ?? (await sniffBlob(input));
  if (kind === 'xpar') return fromXpar(input);
  if (kind === 'par') return fromPar(input);
  if (kind === 'ass') return fromAssFile(input, opts);
  const text = await input.text();
  if (kind === 'vtt') return fromCues('vtt', parseVtt(text), input.size);
  if (kind === 'srt') return fromCues('srt', parseVtt(text), input.size);
  if (kind === 'ttml') return fromCues('ttml', parseTtml(text), input.size);
  throw new Error('PAR: this file is not an ASS/SSA script, a WebVTT/SRT/TTML subtitle, an XPAR or a PAR file');
};
