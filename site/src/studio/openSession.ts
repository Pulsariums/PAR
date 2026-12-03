import { openXpar, parHeader, type ParHeader } from '../../../src/format';
import { openSourceInWorker, sniffBlob } from '../../../src/source';
import { t } from '../i18n/i18n';

import type { StudioSession } from './session';

/** The module Worker of the library (indexing and window decoding happen there). */
const sourceWorker = (): Worker => new Worker(new URL('../../../src/source/worker.ts', import.meta.url), { type: 'module' });

/** Sniffs a Blob (ASS / WebVTT / SRT / TTML / XPAR / PAR), opens it in the source Worker and reads a container header. Throws on an unknown format or abort. */
export const openSession = async (blob: Blob, name: string, opts: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<StudioSession> => {
  const t0 = performance.now();
  const sniffed = await sniffBlob(blob);
  if (sniffed === 'unknown') throw new Error(t('st.fail', { error: 'not a subtitle file' }));
  // Text formats (WebVTT / SRT / TTML) have no container: they play as an ASS-style session and never reach openXpar.
  const container = sniffed === 'xpar' || sniffed === 'par' ? sniffed : null;
  const kind: StudioSession['kind'] = container ?? 'ass';
  const source = await openSourceInWorker(blob, { worker: sourceWorker, kind: sniffed, signal: opts.signal, onProgress: opts.onProgress });
  if (opts.signal?.aborted) { source.close?.(); throw new DOMException('aborted', 'AbortError'); }
  let header: ParHeader | null = null;
  let chunks: readonly (import('../../../src/format/indexBlock').ChunkRef)[] | undefined;
  if (container !== null) {
    const xpar = await openXpar(blob);
    header = parHeader(xpar);
    chunks = xpar.chunks;
  }
  return { name, blob, kind, format: sniffed, source, openMs: performance.now() - t0, header, chunks };
};
