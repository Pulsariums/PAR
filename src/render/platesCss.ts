import type { PlatePaint } from './plates';
import { ringShadow } from './ring';
import type { Css } from './textCss';

const px = (n: number): string => `${Math.round(n * 1000) / 1000}px`;

/** Inline-style paint of a text plate. Hidden plates keep their layout (`visibility`), so all plates wrap alike. */
export const plateTextCss = (p: PlatePaint, filter: string, ring: ReadonlyArray<[number, number]>): Css => ({
  visibility: p.visible ? 'visible' : 'hidden',
  color: p.fill,
  '-webkit-text-stroke-width': '0px',
  'text-shadow': ring.length > 0 ? ringShadow(ring, p.stroke).join(', ') : 'none',
  opacity: String(Math.round(p.opacity * 1000) / 1000),
  'background-color': 'transparent',
  padding: '0px',
  'box-shadow': 'none',
  position: 'relative',
  left: px(p.dx),
  top: px(p.dy),
  filter,
});
