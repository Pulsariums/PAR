import type { Size } from '../layout/Layout';
import type { Rect } from '../types/options';

import { div } from './dom';

const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const r6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/**
 * Overlay root (covers the container, never intercepts pointer events) and the stage:
 * a box of the virtual layout size, scaled onto the region with one CSS transform.
 * Resizing therefore only touches the stage transform, never the lines.
 */
export class Overlay {
  readonly root: HTMLDivElement;
  readonly stage: HTMLDivElement;
  private restorePosition: string | null = null;

  constructor(private readonly container: HTMLElement, zIndex: number) {
    this.root = div('par-root', {
      position: 'absolute',
      left: '0px',
      top: '0px',
      width: '100%',
      height: '100%',
      overflow: 'hidden',
      'pointer-events': 'none',
      'user-select': 'none',
      'z-index': String(zIndex),
    });
    this.root.setAttribute('aria-hidden', 'true');
    this.stage = div('par-stage', {
      position: 'absolute',
      overflow: 'hidden',
      'transform-origin': '0 0',
    });
    this.root.appendChild(this.stage);
    const view = container.ownerDocument.defaultView;
    if (view && view.getComputedStyle(container).position === 'static') {
      this.restorePosition = container.style.position;
      container.style.position = 'relative';
    }
    container.appendChild(this.root);
  }

  setZIndex(z: number): void {
    this.root.style.setProperty('z-index', String(z));
  }

  /** Places the stage (layout space) onto `region` (container px). */
  place(region: Rect, layout: Size): void {
    const s = this.stage.style;
    s.setProperty('left', `${r3(region.x)}px`);
    s.setProperty('top', `${r3(region.y)}px`);
    s.setProperty('width', `${layout.width}px`);
    s.setProperty('height', `${layout.height}px`);
    const sx = layout.width > 0 ? region.width / layout.width : 0;
    const sy = layout.height > 0 ? region.height / layout.height : 0;
    s.setProperty('transform', `scale(${r6(sx)}, ${r6(sy)})`);
    // Layout units per device pixel: `\be` is a per-pixel filter in libass (see `blur.ts`).
    s.setProperty('--par-u', String(sy > 0 ? r6(1 / sy) : 1));
  }

  /** Sort keys of the line roots on the stage (read without touching the DOM attributes). */
  private readonly order = new WeakMap<Element, number>();

  /**
   * Inserts a line root keeping DOM order = (layer, file order), as libass composites. Binary search over the stage's children
   * by a cached key: a dense scene inserts hundreds of roots, and a linear scan that parsed two data attributes per child made
   * that quadratic.
   */
  insert(el: HTMLElement, layer: number, index: number): void {
    el.dataset.parLayer = String(layer);
    el.dataset.parIndex = String(index);
    const key = layer * 2 ** 31 + index;
    this.order.set(el, key);
    const kids = this.stage.children;
    const keyOf = (c: Element): number => {
      let k = this.order.get(c);
      if (k === undefined) { const h = c as HTMLElement; k = Number(h.dataset.parLayer) * 2 ** 31 + Number(h.dataset.parIndex); this.order.set(c, k); }
      return k;
    };
    let lo = 0, hi = kids.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (keyOf(kids[mid]) > key) hi = mid; else lo = mid + 1; }
    if (lo < kids.length) this.stage.insertBefore(el, kids[lo]); else this.stage.appendChild(el);
  }

  destroy(): void {
    this.root.remove();
    if (this.restorePosition !== null) this.container.style.position = this.restorePosition;
  }
}
