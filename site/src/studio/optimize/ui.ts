import { t } from '../../i18n/i18n';
import { $ } from '../../player/dom';
import { copyText } from '../../player/snippet';
import { humanBytes } from '../../common/format';
import type { StudioSession } from '../session';

import type { FromOptimizeWorker, ToOptimizeWorker } from './protocol';

/** Largest script read into memory here; bigger ones go through the command line (`par optimize`). */
export const MAX_OPTIMIZE_BYTES = 120 * 1024 * 1024;

/** `name.ass` => `name.optimized.ass`. */
export const optimizedName = (name: string): string => `${name.replace(/\.(ass|ssa|txt)$/i, '')}.optimized.ass`;

export const OPTIMIZE_HTML = `
<details class="st-fold" id="stOptimize">
    <summary><span data-i18n="st.opt"></span></summary>
    <p class="hint" data-i18n="st.optHint"></p>
    <div class="row">
      <label class="fld"><span data-i18n="st.optFps"></span><select id="stOptLegacyFps"><option>23.976</option><option selected>24</option><option>25</option><option>29.97</option><option>30</option><option>50</option><option>59.94</option><option>60</option></select></label>
      <label class="fld"><span data-i18n="st.optMode"></span>
        <select id="stOptLegacyMode"><option value="invisible" data-i18n="st.optInvisible"></option><option value="exact" data-i18n="st.optExact"></option><option value="loose" data-i18n="st.optLoose"></option></select></label>
      <button type="button" class="btn sm primary" id="stOptLegacyRun" data-i18n="st.optRun"></button>
      <button type="button" class="btn sm" id="stOptLegacyCancel" data-i18n="st.cancel" hidden></button>
    </div>
    <p class="hint" id="stOptLegacyStatus" role="status"></p>
    <pre class="code" id="stOptLegacyOut" hidden></pre>
    <div class="row" id="stOptLegacyDone" hidden>
      <button type="button" class="btn sm primary" id="stOptLegacyAdd" data-i18n="st.optAdd"></button>
      <button type="button" class="btn sm" id="stOptLegacySave" data-i18n="st.optSave"></button>
      <button type="button" class="btn sm" id="stOptLegacyCopy" data-i18n="st.optCopy"></button>
    </div>
</details>`;

interface Deps {
  session: () => StudioSession | null;
  add?: (files: File[], select: boolean) => Promise<void>;
  videoFps: () => number | null;
  status?: (msg: string) => void;
}

export const initOptimize = ({ session, add, videoFps }: Deps) => {
  const syncVideoFps = (): void => {
    const v = videoFps();
    const match = v === null ? undefined : [...$<HTMLSelectElement>('stOptLegacyFps').options].find((o) => Math.abs(Number(o.value) - v) < 0.1);
    if (match) $<HTMLSelectElement>('stOptLegacyFps').value = match.value;
  };
  $('stOptimize').addEventListener('toggle', syncVideoFps);

  const legacyRun = $<HTMLButtonElement>('stOptLegacyRun');
  const legacyCancel = $<HTMLButtonElement>('stOptLegacyCancel');
  const legacySay = (msg: string): void => { $('stOptLegacyStatus').textContent = msg; };
  const legacyOut = $('stOptLegacyOut');
  const legacyDone = $('stOptLegacyDone');
  const legacyFpsSel = $<HTMLSelectElement>('stOptLegacyFps');
  let worker: Worker | null = null;
  let seq = 0;
  let result: { name: string; text: string } | null = null;

  const post = (m: ToOptimizeWorker): void => { (worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })).postMessage(m); };

  legacyRun.addEventListener('click', async () => {
    const s = session();
    if (!s) { legacySay(t('st.optNoSub')); return; }
    if (s.kind !== 'ass') { legacySay(t('st.optNotAss')); return; }
    if (s.blob.size > MAX_OPTIMIZE_BYTES) { legacySay(t('st.optBig', { size: humanBytes(s.blob.size) })); return; }
    const id = ++seq;
    legacyRun.hidden = true; legacyCancel.hidden = false; legacyDone.hidden = true; legacyOut.hidden = true; result = null;
    legacySay(t('st.optReading'));
    const text = await s.blob.text();
    if (id !== seq) return;
    const w = (worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
    const onMsg = (e: MessageEvent<FromOptimizeWorker>): void => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.op === 'progress') { legacySay(t('st.optRunning', { pct: Math.round(m.fraction * 100) })); return; }
      w.removeEventListener('message', onMsg);
      legacyRun.hidden = false; legacyCancel.hidden = true;
      if (m.op === 'error') { legacySay(m.aborted ? t('st.cancelled') : t('st.fail', { error: m.message })); return; }
      const st = m.stats;
      const pct = st.eventsIn ? ((1 - st.eventsOut / st.eventsIn) * 100).toFixed(1) : '0';
      result = { name: optimizedName(s.name), text: m.text };
      legacyOut.textContent = t('st.optResult', { a: st.eventsIn.toLocaleString('en-US'), b: st.eventsOut.toLocaleString('en-US'), pct, size0: humanBytes(text.length), size1: humanBytes(m.text.length), chains: st.chains, merged: st.merged, rej: st.rejected, ord: st.orderConflicts, err: Math.round(st.worstError * 100), s: (m.ms / 1000).toFixed(1) });
      legacyOut.hidden = false;
      legacyDone.hidden = st.merged === 0;
      legacySay(st.merged === 0 ? t('st.optNothing') : t('st.optDone'));
    };
    w.addEventListener('message', onMsg);
    post({ op: 'run', id, text, fps: Number(legacyFpsSel.value), mode: $<HTMLSelectElement>('stOptLegacyMode').value as 'exact' });
    legacyCancel.onclick = () => { post({ op: 'cancel', id }); };
  });

  $('stOptLegacyAdd').addEventListener('click', () => { if (result && add) void add([new File([result.text], result.name, { type: 'text/plain' })], true); });
  $('stOptLegacySave').addEventListener('click', () => {
    if (!result) return;
    const url = URL.createObjectURL(new Blob([result.text], { type: 'text/plain' }));
    Object.assign(document.createElement('a'), { href: url, download: result.name }).click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $('stOptLegacyCopy').addEventListener('click', async () => { if (legacyOut.textContent) legacySay((await copyText(legacyOut.textContent)) ? t('st.perfCopied') : t('st.perfCopyFail')); });

  return { sync: syncVideoFps };
};
