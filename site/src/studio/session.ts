import type { ChunkRef } from '../../../src/format/indexBlock';
import type { ParHeader } from '../../../src/format';
import type { SubtitleSource } from '../../../src/index';

/** A subtitle file the Studio has opened. */
export interface StudioSession {
  name: string;
  blob: Blob;
  /** Container kind: text formats (VTT / SRT / TTML) play as ASS-style sessions. */
  kind: 'ass' | 'xpar' | 'par';
  /** What the bytes actually are (the label in the info panel); defaults to the container kind. */
  format?: 'ass' | 'xpar' | 'par' | 'vtt' | 'srt' | 'ttml';
  source: SubtitleSource;
  /** Time from "open" to a ready source (index + header), ms. */
  openMs: number;
  /** XPAR / PAR provenance and settings (container files only). */
  header: ParHeader | null;
  /** Chunk index for fast event density computation (XPAR / PAR). */
  chunks?: readonly ChunkRef[];
}
