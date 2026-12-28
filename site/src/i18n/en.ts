import { benchEn } from './benchEn';
import { convertEn } from './convertEn';
import { watchEn } from './watchEn';
import { libEn } from './libEn';
import { studioPanelsEn } from './studioPanelsEn';
import { studioEn } from './studioEn';
import { compareEn } from './compareEn';
export const en = {
  'nav.skip': 'Skip to the player', 'nav.features': 'Features', 'nav.docs': 'Docs',
  'lang.label': 'Language', 'theme.toggle': 'Toggle light / dark theme',
  'hero.title': 'ASS subtitles, drawn by the browser.',
  'hero.sub': 'PAR renders .ass / .ssa in plain DOM, SVG and CSS. No WebAssembly, no framework, about 72 kB gzipped.',
  'hero.cta': 'Play your subtitles', 'hero.gh': 'View on GitHub', 'hero.live': 'Live: rendered by PAR right now',
  'ctl.pause': 'Pause', 'ctl.play': 'Play',
  'feat.title': 'What you get',
  'f1.t': 'Zero dependencies', 'f1.d': 'About 72 kB gzipped, plain TypeScript, no runtime packages and no WebAssembly download.',
  'f2.t': 'DOM, SVG and CSS', 'f2.d': 'Text stays real text: selectable by tooling, styled by the browser, themed with your fonts.',
  'f3.t': 'Plug and play', 'f3.d': 'Give it a video and the .ass text. Letterbox, resize, play, pause and seek are tracked for you.',
  'f4.t': 'libass semantics', 'f4.d': 'Tag precedence, \\t ordering, karaoke timing and PlayRes fallbacks follow libass (scripts with no PlayRes default to 1080p, or 384x288 on request).',
  'f5.t': 'Deterministic', 'f5.d': 'Same input, same output. Line ids come from file order, never from randomness.',
  'f6.t': 'Your frame rate', 'f6.d': 'Render on every video frame, or cap between 10 and 200 fps. Snap time to the video frame rate.',
  'f7.t': 'Region and layout', 'f7.d': 'Place subtitles on the visible picture, the container or any rectangle, in any virtual resolution.',
  'f8.t': 'Honest limits', 'f8.d': 'Every tag is listed as rendered, approximate or not supported. Check each one in the Lab (Reference).',
'tab.matrix': 'Features', 'tab.code': 'Code',
  'mx.intro': 'Every row loads its preset. Statuses match the README support table.',
  'mx.test': 'Test', 'st.rendered': 'Rendered', 'st.approx': 'Approximate', 'st.unsupported': 'Not supported',
  'code.intro': 'PAR.create call for the current settings:', 'code.copy': 'Copy code', 'code.copied': 'Copied',
'm.lines': 'Active lines', 'm.fps': 'Render FPS (measured)',
  'fonts.intro': 'Scripts name their fonts. Drop .ttf / .otf / .ttc / .woff / .woff2 files (or a .zip of them) anywhere on this section: PAR reads the family name from each font. Fonts embedded in an .ass file load by themselves.',
  'fonts.pick': 'Add font files', 'fonts.testLoad': 'Load generated test font', 'fonts.testSave': 'Download test font', 'fonts.local': 'Use installed fonts',
  'fonts.localOk': 'Installed fonts enabled: names the script uses and nothing else covers are loaded from this device.',
  'fonts.localFail': 'Local font access is unavailable or was denied (Chromium only, needs your permission).',
  'fonts.used': 'Fonts this script uses', 'fonts.loaded': 'Loaded fonts', 'fonts.noneUsed': 'The script uses no text fonts.', 'fonts.noneLoaded': 'No fonts loaded yet.',
  'fonts.missing': 'Missing: {names}. A generic fallback is drawn instead; add the font file to fix it.',
  'fonts.remove': 'Remove', 'fonts.by': '{styles} | {lines} lines', 'fonts.synth': 'synthetic {what}', 'fonts.bold': 'bold', 'fonts.italic': 'italic',
  'fonts.unverified': 'cannot be checked in this browser', 'fonts.loading': 'Loading fonts...', 'fonts.failed': 'failed',
  'fonts.added': 'Added {n} font(s).', 'fonts.error': '{name}: {error}',
  'fonts.how': 'To try it: open the "Fonts: user-supplied" preset, then press "Load generated test font". The lines switch from fallback to solid bars and their chip from missing to user.',
  'st.embedded': 'Embedded', 'st.user': 'User', 'st.local': 'Installed', 'st.system': 'System', 'st.missing': 'Missing',
  'docs.title': 'How to use', 'docs.api': 'Fonts, frame rate, updates', 'docs.bench': 'Measure your file', 'docs.benchText': 'The bench below plays the heavy parts of your subtitle, compares the frames with libass and gives the numbers as JSON. The same run can be started headless:', 'docs.install': 'Install', 'docs.use': 'Use', 'docs.read': 'Read more', 'docs.issues': 'Report an issue',
  'foot.note': 'Rendered with the local PAR source from this repository.',
  ...libEn,
  ...studioPanelsEn,
  ...convertEn,
  ...watchEn,
  'w.avoidControls': 'Avoid controls (push subtitles up)',
  'w.buffering': 'Readying subtitles…',
  'w.settings': 'Settings',
  ...studioEn,
  ...compareEn,
  ...benchEn,
};
export type Dict = Record<keyof typeof en, string>;
