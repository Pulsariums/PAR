import type { compareEn } from './compareEn';

export const compareRu: Record<keyof typeof compareEn, string> = {
  'nav.compare': 'Сравнение',
  'cmp.title': 'PAR, JASSUB и libass',
  'cmp.lead': 'Что это такое, сколько весит и как быстро запускается, насколько PAR отличается от libass. Только измеренные цифры.',
  'cmp.th.dimension': 'Параметр',
  'cmp.th.par': 'PAR',
  'cmp.th.jassub': 'JASSUB',
  'cmp.th.libass': 'libass',
  'cmp.th.par_badge': 'TypeScript',
  'cmp.th.jassub_badge': 'libass в WASM',
  'cmp.th.libass_badge': 'Эталон',

  'cmp.row.arch': 'Что это',
  'cmp.par.arch': 'TypeScript: DOM, SVG и CSS для строк, canvas-спрайты из воркеров для тяжёлых эффектов',
  'cmp.jassub.arch': 'libass, скомпилированный в WebAssembly, рисует через WebGL из воркера',
  'cmp.libass.arch': 'Библиотека на C внутри настольных плееров (mpv, VLC, Aegisub)',

  'cmp.row.size': 'Загрузка (gzip)',
  'cmp.par.size': '72 кБ (par.global.js 0.3.12), других файлов нет',
  'cmp.jassub.size': '≈ 660 кБ (из них 618 кБ WASM) + 146 кБ шрифта по умолчанию (jassub 2.5.41)',
  'cmp.libass.size': 'Часть плеера',

  'cmp.row.startup': 'От создания до первого кадра',
  'cmp.par.startup': '≈ 86 мс (медиана 5 замеров)',
  'cmp.jassub.startup': '≈ 190 мс (медиана 5 замеров)',
  'cmp.libass.startup': 'Не измерялось',

  'cmp.row.render': 'Как рисуется текст',
  'cmp.par.render': 'Текст браузера (DOM / SVG) и canvas-спрайты в разрешении устройства',
  'cmp.jassub.render': 'Битмапы libass в размере отрисовки, композитинг через WebGL',
  'cmp.libass.render': 'Битмапы libass, которые смешивает плеер',

  'cmp.row.parity': 'Отличие от libass',
  'cmp.par.parity': 'В среднем 1,8 / 255 (опенинг) и 2,8 / 255 (эндинг) на Yomi no Tsugai 15',
  'cmp.jassub.parity': 'Нет: это и есть libass',
  'cmp.libass.parity': 'Эталон',

  'cmp.method': 'Измерено 2026-12-28. Размеры: gzip -9 опубликованных файлов. Запуск: локальные файлы, пример из 286 строк, Chromium без окна на 4 ядрах с программной отрисовкой, новый браузер на каждый замер. Отличие от libass: Chrome на GPU T4 против libass через ffmpeg (CHANGELOG 0.3.12). Свой файл замерьте на стенде выше.',
};
