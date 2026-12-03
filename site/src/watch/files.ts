import { sniffBlob } from '../../../src/source';
import { humanBytes } from '../common/format';
import { t } from '../i18n/i18n';
import { classifyFiles, watchDrop } from '../player/dnd';
import { $ } from '../player/dom';

import { isMkv, remuxMkv } from './mkv';
import { initResume } from './resume';
import { srtOrVttToAssFile } from './subtitles';
import type { initFonts } from './fonts';
import type { WatchStage } from './stage';

const SUB = /\.(ass|ssa|txt|vtt|srt|ttml|dfxp|xpar|par)$/i;

/** File intake: three pickers (video, subtitle, fonts) plus drop anywhere on the page. Every file is routed by its kind, so one drop of all three works. */
export const initFiles = (stage: WatchStage, fonts: ReturnType<typeof initFonts>, root: HTMLElement) => {
  const status = (msg: string, err = false): void => { const s = $('wStatus'); s.textContent = msg; s.classList.toggle('err', err); };
  const names = { video: '', sub: '', fonts: 0 };
  const resume = initResume(stage.video);
  /** Each video pick gets a number; a conversion that finishes after a newer pick is dropped. */
  let videoTok = 0;
  const draw = (): void => {
    $('wVideoName').textContent = stage.blank ? t('w.blank') : names.video || t('w.none');
    $('wSubName').textContent = names.sub || t('w.none');
    $('wFontsName').textContent = names.fonts ? t('w.fontsN', { n: names.fonts }) : t('w.fontsNone');
    stage.box.classList.toggle('has-video', stage.ready);
    stage.box.classList.toggle('blank', stage.blank);
    $('wEmpty').hidden = stage.ready;
  };

  const addVideo = async (file: File): Promise<void> => {
    const tok = ++videoTok;
    names.video = `${file.name} (${humanBytes(file.size)})`;
    resume.track(null);
    let play = file;
    let failed = false;
    if (isMkv(file)) {
      draw();
      status(t('w.remuxing', { pct: 0 }));
      try {
        const blob = await remuxMkv(file, (p) => { if (tok === videoTok) status(t('w.remuxing', { pct: Math.round(p * 100) })); });
        play = new File([blob], file.name.replace(/\.mkv$/i, '.mp4'), { type: 'video/mp4' });
      } catch (e) {
        failed = true;
        console.warn('MKV remux failed, trying direct playback', e);
        if (tok === videoTok) status(t('w.mkvFail', { error: e instanceof Error ? e.message : String(e) }), true);
      }
    }
    if (tok !== videoTok) return;
    stage.setVideo(play);
    resume.track(file);
    draw();
    if (!failed) status(names.sub && stage.session ? '' : t('w.videoOk'));
  };
  const addBlank = (): void => {
    videoTok++;
    resume.track(null);
    stage.setBlank();
    draw();
    status(stage.session ? t('w.subReady', { n: stage.session.source.eventCount.toLocaleString('en-US') }) : t('w.blankOk'));
  };
  const addSub = async (file: File): Promise<void> => {
    const state = $('wState');
    try {
      let play = file;
      if (/\.(srt|vtt)$/i.test(file.name)) {
        const conv = await srtOrVttToAssFile(file);
        if (!conv) { status(t('w.subBad', { name: file.name }), true); return; }
        play = conv;
      } else {
        const kind = await sniffBlob(file).catch(() => 'unknown' as const);
        if (kind === 'unknown') { status(t('w.subBad', { name: file.name }), true); return; }
      }
      state.hidden = false;
      const s = await stage.setSubtitle(play, (d, n) => { state.textContent = t('w.reading', { pct: Math.round((d / Math.max(1, n)) * 100) }); });
      if (!s) return;
      names.sub = `${file.name} (${humanBytes(file.size)})`;
      draw();
      status(stage.ready ? t('w.subReady', { n: s.source.eventCount.toLocaleString('en-US') }) : t('w.needVideo'));
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      status(t('w.fail', { error: e instanceof Error ? e.message : String(e) }), true);
    } finally { state.hidden = true; }
  };
  const addFonts = async (files: File[]): Promise<void> => {
    const r = await fonts.add(files).catch((e: unknown) => ({ added: 0, errors: [String(e)] }));
    status(r.errors.length ? t('w.fontsErr', { n: r.added, e: r.errors.join('; ') }) : t('w.fontsAdded', { n: r.added }), r.errors.length > 0 && r.added === 0);
  };

  const route = (files: File[]): void => {
    const c = classifyFiles(files, SUB);
    if (c.fonts.length) void addFonts(c.fonts);
    if (c.subs.length) void addSub(c.subs[0]!);
    if (c.videos.length) void addVideo(c.videos[0]!);
    if (!c.fonts.length && !c.subs.length && !c.videos.length && files.length) status(t('w.unknown', { name: files[0]!.name }), true);
  };
  const bind = (inputId: string, buttons: string[]): void => {
    const input = $<HTMLInputElement>(inputId);
    buttons.forEach((b) => $(b).addEventListener('click', () => input.click()));
    input.addEventListener('change', () => { route([...(input.files ?? [])]); input.value = ''; });
  };
  bind('wFileVideo', ['wPickVideo', 'wPickVideo0']);
  ['wPickBlank', 'wPickBlank0'].forEach((b) => $(b).addEventListener('click', addBlank));
  bind('wFileSub', ['wPickSub', 'wPickSub0']);
  bind('wFileFonts', ['wPickFonts', 'wPickFonts0']);
  const onLocal = async (): Promise<void> => {
    try {
      const ok = await stage.par.loadLocalFonts();
      if (ok) stage.par.refresh();
      status(ok ? t('fonts.localOk') : t('fonts.localFail'), !ok);
    } catch {
      status(t('fonts.localFail'), true);
    }
  };
  ['wLocalFonts', 'wLocalFontsBtn'].forEach((id) => {
    const el = root.querySelector<HTMLElement>(`#${id}`) ?? document.getElementById(id);
    if (el) el.addEventListener('click', () => { void onLocal(); });
  });
  watchDrop(document.body, route);
  stage.video.addEventListener('error', () => { if (stage.hasVideo && stage.video.error) status(t('w.vErr'), true); });

  return { draw, fontCount: (n: number): void => { names.fonts = n; draw(); }, status };
};
