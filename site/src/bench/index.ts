import { parseScript, writtenPlayRes } from '../../../src/index';
import { applyI18n, onLang, t } from '../i18n/i18n';
import { humanBytes } from '../common/format';
import { download } from '../common/download';
import { copyText } from '../player/snippet';
import { probeFps } from '../studio/fpsDetect';

import type { FromAnalyzeWorker, ToAnalyzeWorker } from './analyze/protocol';
import { driverGrab, tabGrabber, type Grabber } from './capture';
import { isSoftwareGpu } from './env';
import { fetchFile, fontBytes, kindOf, shortHash, videoUrl } from './files';
import { BENCH_HTML } from './markup';
import { fmtTime, heavyRegions, parseRanges, parseTime, type Region } from './regions';
import { renderRegions } from './regionsView';
import { isResult, summaryText, type BenchResult } from './result';
import { renderLong, renderShots, renderTable } from './resultView';
import { runBench, type CompareShot, type Inputs, type Progress, type RunConfig } from './runner';
import { Stage } from './stage';
import { variantById, VARIANTS } from './variants';

const BASE_KEY = 'par.bench.base';

/** Automation surface (see docs/bench.md): a driver uploads files through the inputs, then calls `run`. */
export interface BenchApi {
  state: 'idle' | 'loading' | 'running' | 'done' | 'error';
  result: BenchResult | null;
  error: string | null;
  /** Resolves when the loaded files are parsed and the regions are found. */
  whenReady(): Promise<void>;
  run(cfg?: Partial<{ regions: string; variants: string; repeat: number; compare: number }>): Promise<BenchResult>;
  setBaseline(json: string | BenchResult | null): void;
}

export const initBench = (root: HTMLElement): BenchApi => {
  root.innerHTML = BENCH_HTML;
  applyI18n(root);
  const $ = <T extends HTMLElement = HTMLElement>(id: string): T => root.querySelector<T>(`#${id}`)!;
  const stage = new Stage($('bStage'), $<HTMLVideoElement>('bVideo'), $<HTMLCanvasElement>('bCard'));
  const files: { sub: File | null; video: File | null; fonts: File[] } = { sub: null, video: null, fonts: [] };
  let inputs: Inputs | null = null;
  let regions: Region[] = [];
  let chosen = new Set<number>();
  let result: BenchResult | null = null;
  let shots: CompareShot[] = [];
  let base: BenchResult | null = null;
  let abort: AbortController | null = null;
  let ready: Promise<void> = Promise.resolve();
  let analyzer: Worker | null = null;
  let analyzeId = 0;
  const api: BenchApi = { state: 'idle', result: null, error: null, whenReady: () => ready, run: (c) => run(c), setBaseline: (j) => setBase(j) };

  try { const s = localStorage.getItem(BASE_KEY); if (s) { const v = JSON.parse(s) as unknown; if (isResult(v)) base = v; } } catch { /* no baseline */ }

  // ---- files ----
  let infoText: () => string = () => '';
  const info = (msg: string | (() => string)): void => { infoText = typeof msg === 'string' ? () => msg : msg; $('bInfo').textContent = infoText(); };
  const drawFiles = (): void => {
    const rows: Array<[string, string, () => void]> = [];
    if (files.sub) rows.push([t('b.sub'), `${files.sub.name} · ${humanBytes(files.sub.size)}`, () => { files.sub = null; void load(); }]);
    if (files.video) rows.push([t('b.video'), `${files.video.name} · ${humanBytes(files.video.size)}`, () => { files.video = null; void load(); }]);
    files.fonts.forEach((f, i) => rows.push([t('b.fonts'), `${f.name} · ${humanBytes(f.size)}`, () => { files.fonts.splice(i, 1); void load(); }]));
    $('bFiles').replaceChildren(...rows.map(([kind, text, remove]) => {
      const li = document.createElement('li');
      const k = document.createElement('span'); k.className = 'bk'; k.textContent = kind;
      const n = document.createElement('span'); n.className = 'bn'; n.textContent = text;
      const x = document.createElement('button'); x.type = 'button'; x.className = 'bx'; x.textContent = '×'; x.setAttribute('aria-label', t('b.remove'));
      x.addEventListener('click', remove);
      li.append(k, n, x);
      return li;
    }));
    $('bFpsRow').hidden = !!files.video;
  };

  const take = (list: Iterable<File>): Promise<void> => {
    for (const f of list) {
      const k = kindOf(f);
      if (k === 'sub') files.sub = f; else if (k === 'video') files.video = f; else if (k === 'font' || k === 'zip') files.fonts.push(f);
    }
    return load();
  };

  const drawRegions = (): void => {
    renderRegions($('bRegs'), regions, chosen, {
      toggle: (i, on) => { if (on) chosen.add(i); else chosen.delete(i); syncRun(); },
      show: (time) => { if (!abort) void stage.seek(time); },
      remove: (i) => { regions.splice(i, 1); chosen = new Set([...chosen].filter((x) => x !== i).map((x) => (x > i ? x - 1 : x))); drawRegions(); syncRun(); },
    });
    $('bRegHint').textContent = !inputs ? t('b.regNone') : regions.length ? '' : t('b.regEmpty');
  };
  const syncRun = (): void => { $<HTMLButtonElement>('bRun').disabled = !inputs || !chosen.size || !!abort; };

  const analyze = (text: string, fps: number): Promise<Region[]> => new Promise((done) => {
    analyzer ??= new Worker(new URL('./analyze/worker.ts', import.meta.url), { type: 'module' });
    const id = ++analyzeId;
    const w = analyzer;
    const onMsg = (e: MessageEvent<FromAnalyzeWorker>): void => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.op === 'progress') { $('bRegHint').textContent = t('b.scan', { p: Math.round(m.fraction * 100) }); return; }
      w.removeEventListener('message', onMsg);
      done(m.op === 'done' ? heavyRegions(m.report.seconds, m.report.input.durationS) : []);
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ op: 'run', id, blob: new Blob([text]), kind: 'ass', fps, width: 0 } satisfies ToAnalyzeWorker);
  });

  let videoSrc: string | null = null;
  const load = async (): Promise<void> => {
    drawFiles();
    api.state = 'loading';
    ready = (async () => {
      if (videoSrc) { URL.revokeObjectURL(videoSrc); videoSrc = null; }
      if (files.video) {
        videoSrc = await videoUrl(files.video, (p) => info(t('b.remux', { p: Math.round(p * 100) })));
        stage.setVideo(videoSrc);
        if (stage.video.readyState < 1) await new Promise((r) => stage.video.addEventListener('loadedmetadata', r, { once: true }));
        stage.fps = (await probeFps(videoSrc)) ?? 23.976;
      } else {
        stage.setVideo(null);
        stage.fps = Number($<HTMLSelectElement>('bFps').value);
      }
      if (!files.sub) { inputs = null; regions = []; chosen.clear(); info(() => (files.video ? t('b.videoFps', { fps: stage.fps }) : t('b.noVideo'))); drawRegions(); syncRun(); return; }
      const text = await files.sub.text();
      const fonts = await fontBytes(files.fonts);
      const script = parseScript(text);
      const written = writtenPlayRes(script.info);
      const durationS = script.events.reduce((m, e) => Math.max(m, e.end), 0);
      if (stage.hasVideo && stage.video.videoWidth) stage.setAspect(stage.video.videoWidth, stage.video.videoHeight);
      else if (written.x > 0 && written.y > 0) stage.setAspect(written.x, written.y); else stage.setAspect(16, 9);
      stage.setScript(text);
      stage.setFonts(fonts.map((f) => f.bytes));
      const par = await stage.rebuild(VARIANTS[0]!);
      const report = await par.preflight();
      const lay = par.getMetrics().layoutSize;
      const res = { width: lay.width, height: lay.height };
      inputs = {
        text, sha: await shortHash(text), fonts: fonts.map((f) => f.bytes), events: script.events.length, durationS, layout: [res.width, res.height],
        video: stage.hasVideo ? { width: stage.video.videoWidth, height: stage.video.videoHeight } : null, missingFonts: report.missing.map((m) => m.name),
      };
      const inp = inputs;
      info(() => `${t('b.script', { events: inp.events.toLocaleString('en-US'), dur: fmtTime(durationS), w: res.width, h: res.height })} · ${stage.hasVideo ? t('b.videoFps', { fps: stage.fps }) : t('b.noVideo')} ${inp.missingFonts.length ? t('b.missing', { list: inp.missingFonts.join(', ') }) : t('b.allFonts')}`);
      regions = [...regions.filter((r) => r.manual), ...await analyze(text, stage.fps)];
      chosen = new Set(regions.map((_, i) => i));
      drawRegions();
      syncRun();
    })().then(() => { api.state = 'idle'; }, (e: unknown) => { api.state = 'error'; api.error = String(e); info(t('b.err', { e: e instanceof Error ? e.message : String(e) })); });
    return ready;
  };

  for (const [id, multi] of [['bSub', false], ['bVid', false], ['bFonts', true]] as const) {
    const input = $<HTMLInputElement>(id);
    input.addEventListener('change', () => { if (input.files) void take(multi ? [...input.files] : input.files[0] ? [input.files[0]] : []); input.value = ''; });
  }
  const drop = $('bench');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer?.files.length) void take([...e.dataTransfer.files]); });
  $<HTMLSelectElement>('bFps').addEventListener('change', () => { if (!files.video) void load(); });

  $<HTMLFormElement>('bRange').addEventListener('submit', (e) => {
    e.preventDefault();
    const a = parseTime($<HTMLInputElement>('bFrom').value), b = parseTime($<HTMLInputElement>('bTo').value);
    if (!(a < b)) { $('bRegHint').textContent = t('b.badRange'); return; }
    regions.push({ start: a, end: b, peak: 0, buildMs: 0, manual: true });
    chosen.add(regions.length - 1);
    drawRegions(); syncRun();
  });

  // ---- running ----
  const progress = (p: Progress): void => {
    $('bProg').textContent = p.k === 'load' ? t('b.p.load', { label: p.label })
      : p.k === 'play' ? t('b.p.play', { label: p.label, cur: fmtTime(p.cur), end: fmtTime(p.end) }) : t('b.p.cmp', { label: p.label, i: p.i, n: p.n });
  };
  const drawResult = (): void => {
    const has = !!result;
    $('bResHint').hidden = has;
    for (const id of ['bCopy', 'bCopyText', 'bSave', 'bSetBase']) $<HTMLButtonElement>(id).disabled = !has;
    $('bClearBase').hidden = !base;
    $('bBaseInfo').textContent = base ? (result && base.input.sha !== result.input.sha ? t('b.baseOther') : t('b.baseOn', { v: base.par, at: base.at.slice(0, 16).replace('T', ' ') })) : '';
    if (!result) { $<HTMLTableElement>('bTable').innerHTML = ''; $('bLong').innerHTML = ''; $('bShots').replaceChildren(); return; }
    renderTable($<HTMLTableElement>('bTable'), result, base);
    renderLong($('bLong'), result);
    renderShots($('bShots'), shots, result.libassSkipped);
  };

  const config = (c: Parameters<BenchApi['run']>[0] = {}): RunConfig => {
    const regs = c.regions ? (c.regions.startsWith('auto') ? regions.filter((r) => !r.manual).slice(0, Number(c.regions.split(':')[1]) || 8) : parseRanges(c.regions)) : regions.filter((_, i) => chosen.has(i));
    const ids = c.variants ? c.variants.split(',') : [$<HTMLSelectElement>('bVarA').value, $<HTMLSelectElement>('bVarB').value].filter(Boolean);
    const variants = [...new Set(ids)].map(variantById).filter((v): v is NonNullable<typeof v> => !!v);
    return { regions: regs, variants: variants.length ? variants : [VARIANTS[0]!], repeat: Math.max(1, c.repeat ?? Number($<HTMLSelectElement>('bRepeat').value)), compareFrames: Math.max(0, c.compare ?? Number($<HTMLSelectElement>('bCmp').value)) };
  };

  async function run(c?: Parameters<BenchApi['run']>[0], grabber: Grabber | null = null, grabberError: string | null = null): Promise<BenchResult> {
    await ready;
    if (!inputs) throw new Error('no subtitle loaded');
    if (abort) throw new Error('already running');
    const cfg = config(c);
    if (!cfg.regions.length) throw new Error('no region');
    abort = new AbortController();
    api.state = 'running';
    syncRun();
    $('bStop').hidden = false;
    const g = grabber ?? (cfg.compareFrames > 0 ? driverGrab() : null);
    const t0 = performance.now();
    try {
      const out = await runBench(stage, inputs, cfg, { progress, signal: abort.signal, grabber: g, grabberError: g ? null : grabberError ?? 'no pixel source (open the page through tools/site-bench or allow tab sharing)' }, fmtTime);
      result = out.result; shots = out.shots;
      api.result = result; api.state = 'done';
      $('bProg').textContent = abort.signal.aborted ? t('b.p.stopped') : t('b.p.done', { n: result.rows.length, s: Math.round((performance.now() - t0) / 1000) });
      drawResult();
      console.log(`PAR-BENCH-RESULT ${JSON.stringify(result)}`);
      return result;
    } catch (e) {
      api.state = 'error'; api.error = e instanceof Error ? e.message : String(e);
      $('bProg').textContent = t('b.err', { e: api.error });
      throw e;
    } finally {
      g?.close();
      abort = null;
      $('bStop').hidden = true;
      syncRun();
    }
  }

  $('bRun').addEventListener('click', () => {
    void (async () => {
      // Tab sharing has to start from the click itself; a driver's grabber needs no permission.
      let g: Grabber | null = driverGrab();
      let why: string | null = null;
      if (!g && Number($<HTMLSelectElement>('bCmp').value) > 0) {
        $('bProg').textContent = t('b.ask');
        try { g = await tabGrabber(stage.box); } catch (e) { why = e instanceof Error ? e.message : String(e); }
      }
      await run(undefined, g, why).catch(() => undefined);
    })();
  });
  $('bStop').addEventListener('click', () => abort?.abort());

  // ---- result actions ----
  const flash = (): void => { $('bProg').textContent = t('b.copied'); };
  $('bCopy').addEventListener('click', () => { if (result) void copyText(JSON.stringify(result, null, 1)).then(() => flash()); });
  $('bCopyText').addEventListener('click', () => { if (result) void copyText(summaryText(result, base)).then(() => flash()); });
  $('bSave').addEventListener('click', () => { if (result) download(new Blob([JSON.stringify(result, null, 1)], { type: 'application/json' }), `par-bench-${result.par}-${result.at.slice(0, 19).replace(/[:T]/g, '')}.json`); });
  function setBase(j: string | BenchResult | null): void {
    if (j === null) { base = null; try { localStorage.removeItem(BASE_KEY); } catch { /* ignore */ } drawResult(); return; }
    let v: unknown = j;
    if (typeof j === 'string') { try { v = JSON.parse(j); } catch { v = null; } }
    if (!isResult(v)) { $('bBaseInfo').textContent = t('b.baseBad'); return; }
    base = v;
    try { localStorage.setItem(BASE_KEY, JSON.stringify(v)); } catch { /* too big or private mode: kept for this visit */ }
    drawResult();
  }
  $('bSetBase').addEventListener('click', () => { if (result) setBase(result); });
  $('bClearBase').addEventListener('click', () => setBase(null));
  $('bPasteBase').addEventListener('click', () => { $('bPaste').hidden = !$('bPaste').hidden; });
  $('bBaseApply').addEventListener('click', () => { setBase($<HTMLTextAreaElement>('bBaseText').value); $('bPaste').hidden = true; });

  // ---- environment ----
  const env = (): void => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const gpu = gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : null;
    $('bEnv').textContent = gpu ? `${t('b.gpu', { gpu })}${isSoftwareGpu(gpu) ? ` ${t('b.soft')}` : ''}` : '';
  };
  env();
  onLang(() => { env(); drawFiles(); drawRegions(); drawResult(); $('bInfo').textContent = infoText(); });
  drawFiles(); drawRegions(); drawResult();

  // ---- URL: files by address and an automatic run (?bench&ass=...&run=1) ----
  const q = new URLSearchParams(location.search);
  const urls = [q.get('ass'), q.get('video'), ...(q.get('fonts')?.split(',') ?? [])].filter((u): u is string => !!u);
  if (urls.length) ready = Promise.all(urls.map(fetchFile)).then(take).catch((e: unknown) => info(t('b.err', { e: String(e) })));
  if (q.get('run') === '1') {
    void (async () => {
      await new Promise((r) => setTimeout(r, 0));
      await ready;
      const num = (k: string): number | undefined => (q.has(k) ? Number(q.get(k)) : undefined);
      await run({ regions: q.get('regions') ?? 'auto', variants: q.get('variants') ?? undefined, repeat: num('repeat'), compare: num('compare') }).catch(() => undefined);
    })();
  }
  (globalThis as { __parBench?: BenchApi }).__parBench = api;
  return api;
};
