/** Compare section. Every figure is measured; how is in cmp.method (keep it in step when a number changes). */
export const compareEn = {
  'nav.compare': 'Compare',
  'cmp.title': 'PAR vs JASSUB vs libass',
  'cmp.lead': 'What each one is, what it costs to download and start, and how far PAR is from libass. Only measured numbers.',
  'cmp.th.dimension': 'Dimension',
  'cmp.th.par': 'PAR',
  'cmp.th.jassub': 'JASSUB',
  'cmp.th.libass': 'libass',
  'cmp.th.par_badge': 'TypeScript',
  'cmp.th.jassub_badge': 'libass in WASM',
  'cmp.th.libass_badge': 'Reference',

  'cmp.row.arch': 'What it is',
  'cmp.par.arch': 'TypeScript: DOM, SVG and CSS for lines, canvas sprites built in Workers for heavy effects',
  'cmp.jassub.arch': 'libass compiled to WebAssembly, drawn with WebGL from a Worker',
  'cmp.libass.arch': 'C library inside desktop players (mpv, VLC, Aegisub)',

  'cmp.row.size': 'Download (gzip)',
  'cmp.par.size': '72 kB (par.global.js 0.3.12), no other file',
  'cmp.jassub.size': '≈ 660 kB (618 kB of it WASM) + 146 kB default font (jassub 2.5.41)',
  'cmp.libass.size': 'Part of the player',

  'cmp.row.startup': 'Create to first frame',
  'cmp.par.startup': '≈ 86 ms (median of 5)',
  'cmp.jassub.startup': '≈ 190 ms (median of 5)',
  'cmp.libass.startup': 'Not measured',

  'cmp.row.render': 'How text is drawn',
  'cmp.par.render': 'Browser text (DOM / SVG) and canvas sprites at device resolution',
  'cmp.jassub.render': 'libass bitmaps at the render size, composited with WebGL',
  'cmp.libass.render': 'libass bitmaps blended by the player',

  'cmp.row.parity': 'Difference from libass',
  'cmp.par.parity': 'Mean 1.8 / 255 (opening) and 2.8 / 255 (ending) on Yomi no Tsugai 15',
  'cmp.jassub.parity': 'None: it is libass',
  'cmp.libass.parity': 'The reference',

  'cmp.method': 'Measured on 2026-12-28. Sizes: gzip -9 of the published files. Start: local files, the 286-line sample script, headless Chromium on 4 CPU cores with software rendering, a fresh browser per run. Difference from libass: Chrome on a T4 GPU against libass through ffmpeg (CHANGELOG 0.3.12). Measure your own file in the bench above.',
};
