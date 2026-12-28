import { t } from '../i18n/i18n';

import { fmtTime, type Region } from './regions';

/** The region list: a checkbox per region (all checked when found), its time span (clicking it shows that moment), what makes it heavy. */
export const renderRegions = (host: HTMLElement, regions: readonly Region[], chosen: ReadonlySet<number>, on: { toggle(i: number, on: boolean): void; show(t: number): void; remove(i: number): void }): void => {
  host.replaceChildren(...regions.map((r, i) => {
    const li = document.createElement('li');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = chosen.has(i);
    box.setAttribute('aria-label', `${fmtTime(r.start)}–${fmtTime(r.end)}`);
    box.addEventListener('change', () => on.toggle(i, box.checked));
    const span = document.createElement('button');
    span.type = 'button';
    span.className = 'breg-t mono';
    span.textContent = `${fmtTime(r.start)}–${fmtTime(r.end)}`;
    span.addEventListener('click', () => on.show(r.start));
    const meta = document.createElement('span');
    meta.className = 'muted';
    meta.textContent = r.manual ? t('b.manual') : `${t('b.peak', { n: r.peak })} · ${t('b.build', { ms: r.buildMs })}`;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'bx';
    del.textContent = '×';
    del.setAttribute('aria-label', t('b.remove'));
    del.addEventListener('click', () => on.remove(i));
    li.append(box, span, meta, del);
    return li;
  }));
};
