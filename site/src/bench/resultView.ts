import { t } from '../i18n/i18n';
import type { Dict } from '../i18n/en';

import { fmtTime } from './regions';
import { baselineRow, meanDiff, type BenchResult } from './result';
import type { Rgba } from './diff';
import type { CompareShot } from './runner';
import type { RunStats } from './summary';

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Which way is better for a column: higher (fps) or lower (everything else). */
type Col = { key: keyof Dict; get: (s: RunStats) => number | null; better: 'up' | 'down' };
const COLS: Col[] = [
  { key: 'b.c.fps', get: (s) => s.fps, better: 'up' },
  { key: 'b.c.p50', get: (s) => s.frameMs.p50, better: 'down' },
  { key: 'b.c.p95', get: (s) => s.frameMs.p95, better: 'down' },
  { key: 'b.c.p99', get: (s) => s.frameMs.p99, better: 'down' },
  { key: 'b.c.o33', get: (s) => s.over33, better: 'down' },
  { key: 'b.c.o50', get: (s) => s.over50, better: 'down' },
  { key: 'b.c.par', get: (s) => s.parMs.p95, better: 'down' },
  { key: 'b.c.pending', get: (s) => s.pendingMax, better: 'down' },
  { key: 'b.c.built', get: (s) => s.built, better: 'down' },
  { key: 'b.c.heap', get: (s) => s.heapMB.max, better: 'down' },
];

const delta = (v: number, b: number, better: 'up' | 'down'): string => {
  const d = Math.round((v - b) * 10) / 10;
  if (!d) return ' <span class="bd">(0)</span>';
  const good = better === 'up' ? d > 0 : d < 0;
  return ` <span class="bd ${good ? 'good' : 'bad'}">(${d > 0 ? '+' : ''}${d})</span>`;
};

/** The table: one row per region × setting, the baseline's change in brackets when a baseline of the same file is set. */
export const renderTable = (table: HTMLTableElement, res: BenchResult, base: BenchResult | null): void => {
  const head = `<thead><tr><th scope="col">${t('b.c.region')}</th><th scope="col">${t('b.c.variant')}</th>${COLS.map((c) => `<th scope="col">${t(c.key)}</th>`).join('')}<th scope="col">${t('b.c.diff')}</th></tr></thead>`;
  const body = res.rows.map((row) => {
    const b = baselineRow(base, res, row)?.stats;
    const cells = COLS.map((c) => {
      const v = c.get(row.stats), w = b ? c.get(b) : null;
      return `<td>${v ?? '–'}${v !== null && w !== null && w !== undefined ? delta(v, w, c.better) : ''}</td>`;
    }).join('');
    const first = row.variant === res.settings.variants[0];
    const lib = first ? meanDiff(res, row.region) : null;
    const libBase = base && base.input.sha === res.input.sha ? meanDiff(base, row.region) : null;
    const libCell = lib ? `${lib.mean}${libBase ? delta(lib.mean, libBase.mean, 'down') : ''}` : '–';
    const spread = row.fpsAll.length > 1 ? ` title="${row.fpsAll.join(' / ')}"` : '';
    return `<tr><th scope="row">${fmtTime(row.region.start)}–${fmtTime(row.region.end)}</th><td>${esc(t(`b.v.${row.variant}` as keyof Dict))}</td>${cells.replace('<td>', `<td${spread}>`)}<td>${libCell}</td></tr>`;
  }).join('');
  table.innerHTML = head + `<tbody>${body}</tbody>`;
};

const causeText = (f: RunStats['longFrames'][number]): string => {
  if (f.cause === 'script') return t('b.cause.script', { ms: f.causeMs });
  if (f.cause === 'layout') return t('b.cause.layout', { ms: f.causeMs });
  if (f.cause === 'off-main') return t('b.cause.off');
  return t('b.cause.none');
};

/** The longest frames of every row, with where the time went. */
export const renderLong = (host: HTMLElement, res: BenchResult): void => {
  const items = res.rows.flatMap((row) => row.stats.longFrames.slice(0, 4).map((f) => ({ row, f }))).sort((a, b) => b.f.ms - a.f.ms).slice(0, 10);
  if (!items.length) { host.innerHTML = ''; return; }
  host.innerHTML = `<h4>${t('b.long')}</h4><ol class="blong">${items.map(({ row, f }) =>
    `<li><b>${f.ms} ms</b> <span class="mono">${fmtTime(f.media)}</span> <span class="muted">${esc(t(`b.v.${row.variant}` as keyof Dict))}</span><br /><span>${esc(causeText(f))}</span>${f.top.length ? `<br /><span class="mono muted">${f.top.map((x) => `${esc(x.name)} ${x.ms} ms`).join(' · ')}</span>` : ''}</li>`).join('')}</ol>`;
};

const thumb = (img: Rgba, label: string): HTMLElement => {
  const fig = document.createElement('figure');
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  const cap = document.createElement('figcaption');
  cap.textContent = label;
  fig.append(c, cap);
  return fig;
};

/** PAR, libass and their difference side by side for every compared frame. */
export const renderShots = (host: HTMLElement, shots: readonly CompareShot[], skipped: string | undefined): void => {
  host.replaceChildren();
  if (!shots.length && !skipped) return;
  const h = document.createElement('h4');
  h.textContent = t('b.cmp');
  host.append(h);
  if (skipped) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = t('b.noCapture', { why: skipped }); host.append(p); }
  for (const s of shots) {
    const row = document.createElement('div');
    row.className = 'bshot';
    const meta = document.createElement('p');
    meta.className = 'hint';
    meta.textContent = `${fmtTime(s.t)} · ${t('b.diffMean', { m: s.mean, p: s.over8 })}`;
    const pics = document.createElement('div');
    pics.className = 'bpics';
    pics.append(thumb(s.par, 'PAR'), thumb(s.lib, 'libass'), thumb(s.diff, '|PAR − libass|'));
    row.append(meta, pics);
    host.append(row);
  }
};
