import { analyzeAss, analyzeSource, summaryText, type AnalyzeReport } from '../../../../src/analyze';
import { openSource } from '../../../../src/source/open';

import type { FromAnalyzeWorker, ToAnalyzeWorker } from './protocol';

const jobs = new Map<number, AbortController>();
const post = (m: FromAnalyzeWorker): void => (self as unknown as Worker).postMessage(m);

/** The file's identity is hashed off the page's thread: reading/copying a 170 MB file there would freeze the UI. */
const shaOf = async (blob: Blob): Promise<string> => {
  const d = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(d).slice(0, 6)].map((x) => x.toString(16).padStart(2, '0')).join('');
};

/** ASS is read in the Worker (text, with frame-by-frame runs); XPAR / PAR are opened and read window by window, so nothing is scanned on the page's thread. */
const analyze = async (m: Extract<ToAnalyzeWorker, { op: 'run' }>, ac: AbortController): Promise<AnalyzeReport> => {
  const opt = { fps: m.fps, width: m.width || undefined, signal: ac.signal, onProgress: (fraction: number) => post({ op: 'progress', id: m.id, fraction }) };
  if (m.kind === 'ass') {
    // A huge script only needs the visible-line series for region choice; per-line sprite planning for 642k rows took ~47 s.
    const text = await m.blob.text();
    if (m.blob.size > (32 << 20)) return analyzeAss(text, { ...opt, visibleOnly: true, chains: false });
    return analyzeAss(text, opt);
  }
  const source = await openSource(m.blob, { kind: m.kind, signal: ac.signal });
  try { return await analyzeSource(source, opt); } finally { source.close?.(); }
};

self.addEventListener('message', (e: MessageEvent<ToAnalyzeWorker>) => {
  const m = e.data;
  if (m.op === 'cancel') { jobs.get(m.id)?.abort(); return; }
  const ac = new AbortController();
  jobs.set(m.id, ac);
  const t0 = performance.now();
  Promise.all([analyze(m, ac), shaOf(m.blob)])
    .then(([report, sha]) => post({ op: 'done', id: m.id, report, text: summaryText(report), sha, ms: Math.round(performance.now() - t0) }))
    .catch((err: unknown) => post({ op: 'error', id: m.id, message: err instanceof Error ? err.message : String(err), aborted: ac.signal.aborted }))
    .finally(() => jobs.delete(m.id));
});
