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
    const key = layer * 2 ** 31 + index;
    this.order.set(el, key);
    if (el.parentNode === this.stage) return;
    this.stage.appendChild(el);
  }

  /** Adds a line root to the stage without ordering it yet (see `syncOrder`). */
  attach(el: HTMLElement): void {
    if (el.parentNode !== this.stage) this.stage.appendChild(el);
  }

  /**
   * Orders the stage to exactly `items` (paint order) in one pass. A frame whose roots are already in that order does no
   * DOM mutation at all; reordering one by one with binary insert while the order keys change also corrupted the search
   * (mixed old/new keys moved every line each frame and forced a full layout).
   */
  syncOrder(items: readonly { el: HTMLElement; layer: number; index: number }[]): void {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      this.order.set(it.el, it.layer * 2 ** 31 + it.index);
    }
    const kids = this.stage.children;
    let same = kids.length === items.length;
    if (same) {
      for (let i = 0; i < items.length; i++) if (kids[i] !== items[i].el) { same = false; break; }
    }
    if (same) return;
    for (let i = 0; i < items.length; i++) {
      const el = items[i].el;
      const current = this.stage.children[i] ?? null;
      if (current !== el) this.stage.insertBefore(el, current);
    }
    while (this.stage.children.length > items.length) this.stage.lastElementChild?.remove();
  }

  destroy(): void {
    this.root.remove();
    if (this.restorePosition !== null) this.container.style.position = this.restorePosition;
  }
}
