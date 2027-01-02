import { writtenPlayRes } from '../../../src/index';
import { applyI18n, onLang, t } from '../i18n/i18n';
import { humanBytes } from '../common/format';
import { download } from '../common/download';
import { copyText } from '../player/snippet';
import { probeFps } from '../studio/fpsDetect';
import { openSession } from '../studio/openSession';

import type { FromAnalyzeWorker, ToAnalyzeWorker } from './analyze/protocol';
import { driverGrab, tabGrabber, type Grabber } from './capture';
import { isSoftwareGpu } from './env';
import { fetchFile, fontBytes, kindOf, videoUrl } from './files';
import { BENCH_HTML } from './markup';
import { fmtTime, heavyRegions, parseRanges, parseTime, type Region } from './regions';
import { renderRegions } from './regionsView';
import { isResult, summaryText, type BenchResult } from './result';
import { LivePanel } from './live';
import { renderDetail, renderShots, renderTable } from './resultView';
import { Sampler } from './sampler';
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
  let source: 'virtual' | 'file' = 'virtual';
  let selected = 0;
  let analysis: { text: string; report: unknown } | null = null;
  let preview: Sampler | null = null;
  const live = new LivePanel($('bLive'), () => stage.fps);
  const api: BenchApi = { state: 'idle', result: null, error: null, whenReady: () => ready, run: (c) => run(c), setBaseline: (j) => setBase(j) };
  const seek = $<HTMLInputElement>('bSeek');
  let scrubbing = false;
  const duration = (): number => { const d = stage.duration; return Number.isFinite(d) && d > 0 ? d : 0; };

  /** Shows the timeline time and duration; the slider follows playback unless the user is dragging it. */
  const fmtClock = (): void => {
    const d = duration();
    const cur = d > 0 ? Math.min(Math.max(stage.time, 0), d) : 0;
    $('bTime').textContent = fmtTime(cur);
    $('bDur').textContent = d > 0 ? `/ ${fmtTime(d)}` : '';
    seek.max = String(d > 0 ? d : 1);
    seek.disabled = !(d > 0) || !!abort || api.state === 'loading';
    if (!scrubbing) seek.value = String(cur);
    seek.style.setProperty('--p', `${d > 0 ? (cur / d) * 100 : 0}%`);
    seek.setAttribute('aria-valuetext', d > 0 ? `${fmtTime(cur)} / ${fmtTime(d)}` : fmtTime(cur));
  };
  /** Seeks the stage (virtual clock + render, or video currentTime) and moves the slider and time at once. */
  const scrubTo = (t: number): void => {
    const d = duration();
    if (!(d > 0)) return;
    const at = Math.min(Math.max(t, 0), d);
    $('bTime').textContent = fmtTime(at);
    seek.value = String(at);
    seek.style.setProperty('--p', `${(at / d) * 100}%`);
    seek.setAttribute('aria-valuetext', `${fmtTime(at)} / ${fmtTime(d)}`);
    void stage.seek(at);
  };
  seek.addEventListener('input', () => {
    if (seek.disabled) return;
    scrubbing = true;
    scrubTo(Number(seek.value));
  });
  const endScrub = (): void => { if (!scrubbing) return; scrubbing = false; fmtClock(); };
  seek.addEventListener('change', endScrub);
  seek.addEventListener('pointerup', endScrub);
  seek.addEventListener('pointercancel', endScrub);
  seek.addEventListener('blur', endScrub);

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
    const file = source === 'file';
    $('bVirtualRow').hidden = file;
    $('bVidRow').hidden = !file;
    $('bSrc').querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.src === source)));
  };
  const useVideo = (): boolean => source === 'file' && !!files.video;

  const take = (list: Iterable<File>): Promise<void> => {
    for (const f of list) {
      const k = kindOf(f);
      if (k === 'sub') files.sub = f; else if (k === 'video') { files.video = f; source = 'file'; } else if (k === 'font' || k === 'zip') files.fonts.push(f);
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
  const syncRun = (): void => { $<HTMLButtonElement>('bRun').disabled = !inputs || !chosen.size || !!abort; $<HTMLButtonElement>('bPlay').disabled = !inputs || !!abort; fmtClock(); };

  const analyze = (blob: Blob, fps: number): Promise<{ regions: Region[]; sha: string }> => new Promise((done) => {
    analyzer ??= new Worker(new URL('./analyze/worker.ts', import.meta.url), { type: 'module' });
    const id = ++analyzeId;
    const w = analyzer;
    const onMsg = (e: MessageEvent<FromAnalyzeWorker>): void => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.op === 'progress') { $('bRegHint').textContent = t('b.scan', { p: Math.round(m.fraction * 100) }); return; }
      w.removeEventListener('message', onMsg);
      analysis = m.op === 'done' ? { text: m.text, report: m.report } : null;
      drawAnalysis();
      done({
        regions: m.op === 'done' ? heavyRegions(m.report.seconds, m.report.input.durationS) : [],
        sha: m.op === 'done' ? m.sha : '',
      });
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ op: 'run', id, blob, kind: 'ass', fps, width: 0 } satisfies ToAnalyzeWorker);
  });

  const drawAnalysis = (): void => {
    $('bAnalysis').hidden = !analysis;
    $('bAnalysisText').textContent = analysis?.text ?? '';
  };
  /** Size of the virtual video: the script's own PlayRes, or a chosen size. */
  const virtualSize = (written: { x: number; y: number } | null): [number, number] => {
    const v = $<HTMLSelectElement>('bRes').value;
    if (v !== 'script') { const [w, h] = v.split('x').map(Number); return [w!, h!]; }
    return written && written.x > 0 && written.y > 0 ? [written.x, written.y] : [1920, 1080];
  };

  let videoSrc: string | null = null;
  let loadSeq = 0;
  const load = async (): Promise<void> => {
    const seq = ++loadSeq;
    drawFiles();
    stopPreview();
    api.state = 'loading';
    stage.setDuration(0);
    fmtClock();
    ready = (async () => {
      if (videoSrc) { URL.revokeObjectURL(videoSrc); videoSrc = null; }
      // Same path as the player: the subtitle stays a Blob, indexed and windowed in the source Worker; the page thread
      // never reads or parses the whole file (a 170 MB script froze the bench for seconds on every load and rebuild).
      const session = files.sub
        ? await openSession(files.sub, files.sub.name, {
          onProgress: (done, total) => { if (seq === loadSeq) info(t('b.scan', { p: Math.round((done / Math.max(1, total)) * 100) })); },
        })
        : null;
      if (seq !== loadSeq) { session?.source.close?.(); return; }
      const subSource = session?.source ?? null;
      const written = subSource ? writtenPlayRes(subSource.script.info) : null;
      if (useVideo()) {
        videoSrc = await videoUrl(files.video!, (p) => info(t('b.remux', { p: Math.round(p * 100) })));
        if (seq !== loadSeq) { subSource?.close?.(); return; }
        stage.setVideo(videoSrc);
        if (stage.video.readyState < 1) await new Promise((r) => stage.video.addEventListener('loadedmetadata', r, { once: true }));
        stage.fps = (await probeFps(videoSrc)) ?? 23.976;
      } else {
        stage.setVideo(null);
        const [w, h] = virtualSize(written);
        stage.setVirtual({ width: w, height: h, fps: Number($<HTMLSelectElement>('bFps').value) });
      }
      const where = (): string => (stage.hasVideo ? t('b.videoFps', { fps: stage.fps }) : source === 'file' ? t('b.needVideo') : t('b.virtualOn', { w: stage.virtual.width, h: stage.virtual.height, fps: stage.fps }));
      if (!subSource) { inputs = null; analysis = null; drawAnalysis(); regions = []; chosen.clear(); info(where); drawRegions(); syncRun(); return; }
      const fonts = await fontBytes(files.fonts);
      if (seq !== loadSeq) { subSource.close?.(); return; }
      const durationS = subSource.duration;
      stage.setDuration(durationS);
      if (stage.hasVideo && stage.video.videoWidth) stage.setAspect(stage.video.videoWidth, stage.video.videoHeight);
      else stage.setAspect(stage.virtual.width, stage.virtual.height);
      stage.setSource(subSource);
      stage.setFonts(fonts.map((f) => f.bytes));
      const par = await stage.rebuild(VARIANTS[0]!);
      if (seq !== loadSeq) return;
      const report = await par.preflight();
      if (seq !== loadSeq) return;
      const lay = par.getMetrics().layoutSize;
      const res = { width: lay.width, height: lay.height };
      const analyzed = await analyze(files.sub!, stage.fps);
      if (seq !== loadSeq) return;
      inputs = {
        blob: files.sub!, sha: analyzed.sha, fonts: fonts.map((f) => f.bytes), events: subSource.eventCount, durationS, layout: [res.width, res.height],
        video: stage.hasVideo ? { width: stage.video.videoWidth, height: stage.video.videoHeight } : null, missingFonts: report.missing.map((m) => m.name),
      };
      const inp = inputs;
      info(() => `${t('b.script', { events: inp.events.toLocaleString('en-US'), dur: fmtTime(durationS), w: res.width, h: res.height })} · ${where()} ${inp.missingFonts.length ? t('b.missing', { list: inp.missingFonts.join(', ') }) : t('b.allFonts')}`);
      regions = [...regions.filter((r) => r.manual), ...analyzed.regions];
      chosen = new Set(regions.map((_, i) => i));
      drawRegions();
      syncRun();
    })().then(() => { api.state = 'idle'; fmtClock(); }, (e: unknown) => { api.state = 'error'; api.error = String(e); info(t('b.err', { e: e instanceof Error ? e.message : String(e) })); });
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
  for (const id of ['bFps', 'bRes']) $<HTMLSelectElement>(id).addEventListener('change', () => { if (!useVideo()) void load(); });
  $('bSrc').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-src]');
    if (!b || abort || b.dataset.src === source) return;
    source = b.dataset.src as 'virtual' | 'file';
    void load();
  });

  // ---- preview: play the picture with the live numbers, outside a run ----
  const stopPreview = (): void => {
    if (!preview) return;
    preview.stop(); preview = null;
    stage.pause();
    $('bPlay').textContent = t('ctl.play');
    scrubbing = false;
    fmtClock();
  };
  $('bPlay').addEventListener('click', () => {
    if (abort || !stage.par) return;
    if (preview) { stopPreview(); return; }
    live.reset();
    preview = new Sampler(stage.par, () => stage.time, () => stage.frameMedia, stage.hasVideo ? stage.video : null);
    preview.onFrame = (f) => { live.push(f); fmtClock(); };
    preview.start();
    stage.play();
    $('bPlay').textContent = t('ctl.pause');
  });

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
    if (!result) { $<HTMLTableElement>('bTable').innerHTML = ''; renderDetail($('bDetail'), undefined, false); $('bShots').replaceChildren(); return; }
    const res = result;
    renderTable($<HTMLTableElement>('bTable'), res, base, selected, (i) => { selected = i; drawResult(); });
    renderDetail($('bDetail'), res.rows[selected], res.env.softwareGpu);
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
    stopPreview();
    abort = new AbortController();
    api.state = 'running';
    syncRun();
    $('bStop').hidden = false;
    const g = grabber ?? (cfg.compareFrames > 0 ? driverGrab() : null);
    const t0 = performance.now();
    try {
      live.reset();
      const out = await runBench(stage, inputs, cfg, { progress, live: (f) => { live.push(f); fmtClock(); }, signal: abort.signal, grabber: g, grabberError: g ? null : grabberError ?? 'no pixel source (open the page through tools/site-bench or allow tab sharing)' }, fmtTime);
      result = out.result; shots = out.shots; selected = 0;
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
  $('bAnCopy').addEventListener('click', () => { if (analysis) void copyText(analysis.text).then(() => flash()); });
  $('bAnSave').addEventListener('click', () => { if (analysis) download(new Blob([JSON.stringify(analysis.report, null, 1)], { type: 'application/json' }), 'par-analyze.json'); });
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
  onLang(() => { env(); drawFiles(); drawRegions(); drawResult(); $('bInfo').textContent = infoText(); $('bPlay').textContent = t(preview ? 'ctl.pause' : 'ctl.play'); });
  addEventListener('resize', () => { if (result) renderDetail($('bDetail'), result.rows[selected], result.env.softwareGpu); });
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
