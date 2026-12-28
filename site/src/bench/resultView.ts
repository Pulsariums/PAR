import { t } from '../i18n/i18n';
import type { Dict } from '../i18n/en';

import { drawSeries } from './chart';
import type { Rgba } from './diff';
import { fmtTime } from './regions';
import { baselineRow, meanDiff, type BenchResult, type RunRecord } from './result';
import type { CompareShot } from './runner';
import type { Cause, RunStats } from './summary';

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
  { key: 'b.c.behind', get: (s) => s.behindFrames, better: 'down' },
  { key: 'b.c.seek', get: (s) => s.seekMs, better: 'down' },
  { key: 'b.c.pending', get: (s) => s.pendingMax, better: 'down' },
  { key: 'b.c.heap', get: (s) => s.heapMB.max, better: 'down' },
  { key: 'b.c.sprite', get: (s) => s.spriteMBMax, better: 'down' },
];

const delta = (v: number, b: number, better: 'up' | 'down'): string => {
  const d = Math.round((v - b) * 10) / 10;
  if (!d) return ' <span class="bd">(0)</span>';
  const good = better === 'up' ? d > 0 : d < 0;
  return ` <span class="bd ${good ? 'good' : 'bad'}">(${d > 0 ? '+' : ''}${d})</span>`;
};

const variantName = (id: string): string => t(`b.v.${id}` as keyof Dict);

/** The table: one row per region × setting, the baseline's change in brackets when a baseline of the same file is set. Rows are buttons for the detail view. */
export const renderTable = (table: HTMLTableElement, res: BenchResult, base: BenchResult | null, selected: number, pick: (i: number) => void): void => {
  const head = `<thead><tr><th scope="col">${t('b.c.region')}</th><th scope="col">${t('b.c.variant')}</th>${COLS.map((c) => `<th scope="col">${t(c.key)}</th>`).join('')}<th scope="col">${t('b.c.diff')}</th></tr></thead>`;
  const body = res.rows.map((row, i) => {
    const b = baselineRow(base, res, row)?.stats;
    const cells = COLS.map((c, k) => {
      const v = c.get(row.stats), w = b ? c.get(b) : null;
      const title = k === 0 && row.fpsAll.length > 1 ? ` title="${row.fpsAll.join(' / ')}"` : '';
      return `<td${title}>${v ?? '–'}${v !== null && w !== null && w !== undefined ? delta(v, w, c.better) : ''}</td>`;
    }).join('');
    const first = row.variant === res.settings.variants[0];
    const lib = first ? meanDiff(res, row.region) : null;
    const libBase = lib && base && base.input.sha === res.input.sha ? meanDiff(base, row.region) : null;
    const libCell = lib ? `${lib.mean}${libBase ? delta(lib.mean, libBase.mean, 'down') : ''}` : '–';
    return `<tr data-row="${i}" class="${i === selected ? 'on' : ''}" tabindex="0"><th scope="row">${fmtTime(row.region.start)}–${fmtTime(row.region.end)}</th><td>${esc(variantName(row.variant))}</td>${cells}<td>${libCell}</td></tr>`;
  }).join('');
  table.innerHTML = head + `<tbody>${body}</tbody>`;
  table.querySelectorAll<HTMLTableRowElement>('tbody tr').forEach((tr) => {
    const go = (): void => pick(Number(tr.dataset.row));
    tr.addEventListener('click', go);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  });
};

export const causeText = (c: Cause): string => {
  switch (c.kind) {
    case 'par': return t('b.cause.par', { ms: c.ms ?? 0 }) + (c.detail ? ` (${c.detail})` : '');
    case 'script': return t('b.cause.script', { ms: c.ms ?? 0 });
    case 'layout': return t('b.cause.layout', { ms: c.ms ?? 0 });
    case 'gc': return t('b.cause.gc', { mb: c.mb ?? 0 });
    case 'pending': return t(c.detail === 'missing' ? 'b.cause.missing' : 'b.cause.pending', { n: c.count ?? 0 });
    default: return t('b.cause.off');
  }
};

const kv = (pairs: Array<[keyof Dict, string | number | null]>): string => pairs.map(([k, v]) => `<div><dt>${t(k)}</dt><dd class="mono">${v ?? '–'}</dd></div>`).join('');

/** The selected row: memory and frame time over time, every counter, and its slowest frames with where their time went. */
export const renderDetail = (host: HTMLElement, row: RunRecord | undefined, soft: boolean): void => {
  host.hidden = !row;
  if (!row) return;
  const s = row.stats;
  host.querySelector('#bChartTitle')!.textContent = `${fmtTime(row.region.start)}–${fmtTime(row.region.end)} · ${variantName(row.variant)}`;
  drawSeries(host.querySelector<HTMLCanvasElement>('#bChart')!, s.series);
  host.querySelector('#bKv')!.innerHTML = kv([
    ['b.k.frames', s.frames], ['b.k.max', `${s.frameMs.max} ms`], ['b.k.parMed', `${s.parMs.p50} / ${s.parMs.max} ms`],
    ['b.k.behind', `${s.behindFrames} · ${s.behindMaxMs} ms`], ['b.k.seek', s.seekMs === null ? null : `${s.seekMs} ms`], ['b.k.start', s.startMs === null ? null : `${s.startMs} ms`],
    ['b.k.comp', `${s.compositeMs.p95} / ${s.compositeMs.max} ms`], ['b.k.busy', s.mainBusyPct === null ? null : `${s.mainBusyPct}%`], ['b.k.ready', s.readyMinS === null ? null : `${s.readyMinS} s`],
    ['b.k.held', `${s.held} · ${s.stallMs} ms`],
    ['b.k.heap', `${s.heapMB.start ?? '–'} → ${s.heapMB.end ?? '–'} (${s.heapMB.max ?? '–'}) MB`], ['b.k.sprite', `${s.spriteMBMax} MB`],
    ['b.k.lines', `${s.detail.domLinesMax} / ${s.detail.canvasLinesMax}`], ['b.k.cache', `${s.detail.spriteHits} / ${s.detail.spriteMisses} / ${s.detail.evictions}`],
    ['b.k.built', `${s.built} · ${s.missed} · ${s.missingFrames}`], ['b.k.stalls', s.stalls], ['b.k.shed', `${s.detail.shedFrames} · ${s.detail.detailDropped}`],
    ['b.k.fill', `${s.detail.fillMpxMax} Mpx`], ['b.k.dropped', s.droppedVideo],
  ]) + (soft ? `<div class="wide"><dd class="hint">${esc(t('b.soft'))}</dd></div>` : '');
  const long = host.querySelector('#bLong')!;
  long.innerHTML = s.longFrames.length ? `<h4>${t('b.long')}</h4><ol class="blong">${s.longFrames.map((f) =>
    `<li><b>${f.ms} ms</b> <span class="mono">${fmtTime(f.media)}</span><ul class="bcauses">${(f.causes.length ? f.causes : [{ kind: 'off-main' } as Cause]).map((c) => `<li class="c-${c.kind}">${esc(causeText(c))}</li>`).join('')}</ul>${f.top.length ? `<span class="mono muted">${f.top.map((x) => `${esc(x.name)} ${x.ms} ms`).join(' · ')}</span>` : ''}</li>`).join('')}</ol>` : `<h4>${t('b.long')}</h4><p class="hint">${t('b.noLong')}</p>`;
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
  const grid = document.createElement('div');
  grid.className = 'bshots';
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
    grid.append(row);
  }
  host.append(grid);
};
