import { karaokePhase } from '../anim/Karaoke';
import { clipAt, fadeAlphaAt, positionAt } from '../anim/LineAnim';
import { evalStates, type PreparedLine } from '../anim/Prepared';
import { stateFromStyle, type TextState } from '../anim/State';
import { alignX, alignY, marginAnchor, maxTextWidth } from '../layout/Anchor';
import type { Box } from '../layout/Collision';
import type { Size } from '../layout/Layout';
import type { AssStyle } from '../types/script';

import { clipPathCss } from './clipCss';
import { CssWriter, div, SVG_NS } from './dom';
import { FragmentView } from './FragmentView';
import { PLATE_ROLES, type Role } from './plates';
import { xRatio, type StyleEnv } from './textCss';

/** libass/VSFilter perspective distance for `\frx`/`\fry`, in layout pixels. */
export const PERSPECTIVE = 312.5;

const r3 = (n: number): number => Math.round(n * 1000) / 1000;
export interface LineEnv extends StyleEnv {
  layout: Size;
  /** Device pixels per layout unit (canvas sprite scale) and one video frame in ms (lookahead grid). */
  devScale?: number;
  frameMs?: number;
  styles: Map<string, AssStyle>;
  bottomInset?: number;
}

/** Line rotation around the origin (`\org`, default: anchor), as CSS. Identity => 'none'. */
export const lineTransformCss = (st: TextState): string => {
  const parts: string[] = [];
  if (st.frx !== 0 || st.fry !== 0) parts.push(`perspective(${PERSPECTIVE}px)`);
  if (st.fry !== 0) parts.push(`rotateY(${r3(st.fry)}deg)`);
  if (st.frx !== 0) parts.push(`rotateX(${r3(st.frx)}deg)`);
  if (st.frz !== 0) parts.push(`rotateZ(${r3(-st.frz)}deg)`);
  return parts.join(' ') || 'none';
};

const deg = (ratio: number): number => r3((Math.atan(ratio) * 180) / Math.PI);

/**
 * Text box transform: anchor alignment, x-scale (`\fscx`/`\fscy`) and shear (`\fax`/`\fay`,
 * x' = x + fax*y, y' = y + fay*x, pivot at the box top-left like VSFilter/libass). skewX/skewY are
 * used for the single-axis case: Chromium mis-renders matrix() shear on letter-spaced text.
 */
export const boxTransformCss = (an: number, rx: number, fax: number, fay: number): string => {
  const ax = alignX(an) * 100;
  const ay = alignY(an) * 100;
  let t = `translate(${-ax}%, ${-ay}%) scaleX(${r3(rx)})`;
  if (fax === 0 && fay === 0) return t;
  const shear = fay === 0 ? `skewX(${deg(fax)}deg)` : fax === 0 ? `skewY(${deg(fay)}deg)` : `matrix(1, ${r3(fay)}, ${r3(fax)}, 1, 0, 0)`;
  t += ` translate(${-ax}%, ${-ay}%) ${shear} translate(${ax}%, ${ay}%)`;
  return t;
};

interface Plate {
  box: CssWriter;
  frags: FragmentView[];
}

/**
 * Structural key of a LineView: enough to rebuild its DOM without changing nodes. Two lines with the same key can share
 * a view through `LineView.rebind` (or `LineViewPool`); content, clip, transforms, plates and styles are all updated.
 */
export const lineViewShape = (line: PreparedLine): string => {
  const frags = line.event.fragments;
  let key = `${line.plated ? 'p' : 'a'}|${line.event.lineTags.vclip ? 'v' : '-'}|${frags.length}`;
  for (let i = 0; i < frags.length; i++) {
    const f = frags[i];
    key += f.drawingScale > 0 ? 'D' : f.karaoke?.type === 'kf' ? 'K' : 'T';
  }
  return key;
};

/**
 * DOM of one visible event, built once when it becomes visible:
 * root (rect clip, fade, z-order) > [vector clip wrapper] > layer (rotation/shear around the origin) > plate boxes (anchor, x-scale,
 * wrap) > fragments. Most events have one plate; events with a border and blur or a translucent
 * fill have three (shadow, outline, fill: one full copy of the text each, see `render/plates.ts`).
 *
 * `rebind(line)` reuses the same nodes for another line of the same `lineViewShape` (pooled views avoid node creation and
 * deletion when lines churn every frame); `LineViewPool` manages the idle views.
 */
export class LineView {
  readonly root: HTMLDivElement;
  private readonly layer: CssWriter;
  private readonly plates: Plate[];
  private readonly rootW: CssWriter;
  private readonly vclipWrap: HTMLDivElement | null;
  private readonly vclipW: CssWriter | null = null;
  private readonly shapeKey: string;
  private _line: PreparedLine;
  private defs: SVGElement | null = null;
  private staticClip: string | null = null;
  private applied = false;
  private rx = 1;
  /** Collision shift in layout px (unpositioned lines only). */
  shiftY = 0;

  constructor(line: PreparedLine) {
    this._line = line;
    this.shapeKey = lineViewShape(line);
    const abs = { position: 'absolute', left: '0px', top: '0px', width: '0px', height: '0px' };
    this.root = div('par-line', abs);
    this.root.dataset.parId = line.event.id;
    this.root.style.setProperty('z-index', String(line.event.layer));
    const layerEl = div('par-layer', abs);
    const roles: readonly Role[] = line.plated ? PLATE_ROLES : ['all'];
    this.plates = roles.map((role) => {
      const boxEl = div('par-box', { position: 'absolute' });
      const frags = line.event.fragments.map((f) => new FragmentView(f, line.wrapStyle, role, () => this.defsEl()));
      for (const f of frags) boxEl.appendChild(f.el);
      layerEl.appendChild(boxEl);
      const plate: Plate = { box: new CssWriter(boxEl), frags };
      this.applyPlateStatic(plate, line);
      return plate;
    });
    const vclip = line.event.lineTags.vclip;
    if (vclip) {
      // A vector clip applies together with a rect clip (libass), so it gets its own un-rotated wrapper.
      const wrap = div('par-vclip', abs);
      this.vclipW = new CssWriter(wrap);
      this.vclipW.prop('clip-path', clipPathCss(vclip));
      wrap.appendChild(layerEl);
      this.root.appendChild(wrap);
      this.vclipWrap = wrap;
    } else {
      this.root.appendChild(layerEl);
      this.vclipWrap = null;
    }
    this.rootW = new CssWriter(this.root);
    this.layer = new CssWriter(layerEl);
  }

  /** The line this view currently renders. */
  get line(): PreparedLine { return this._line; }

  /** Structural key shared by every line this view can render without rebuilding its DOM. */
  get shape(): string { return this.shapeKey; }

  canRebind(line: PreparedLine): boolean { return lineViewShape(line) === this.shapeKey; }

  /**
   * Reuses this view's DOM for `line`. Returns false (leaving the view untouched) when the line has another structural
   * shape. Every per-line cache (applied/static clip/collision shift, fragment styles, fallback runs, filters, drawing
   * paths, defs) is reset; call `update()` afterwards so the new line's styles are written.
   */
  rebind(line: PreparedLine): boolean {
    if (!this.canRebind(line)) return false;
    this._line = line;
    this.applied = false;
    this.staticClip = null;
    this.rx = 1;
    this.shiftY = 0;
    // Only touch the attribute when it really changes; data-* mutations invalidate the subtree's style in Blink. Coalesced
    // synthetic ids change every frame, so the existing attribute is kept (their original events are not addressable by id).
    if (!line.event.id.startsWith('coalesced:') && this.root.dataset.parId !== line.event.id) this.root.dataset.parId = line.event.id;
    this.rootW.prop('z-index', String(line.event.layer));
    if (this.defs) {
      // Drop the old line's filter defs with their <svg>; filters are created again only when the new line needs them.
      (this.defs.parentNode as Element | null)?.remove();
      this.defs = null;
    }
    const frags = line.event.fragments;
    for (const p of this.plates) {
      this.applyPlateStatic(p, line);
      for (let i = 0; i < p.frags.length; i++) p.frags[i].rebind(frags[i], line.wrapStyle);
    }
    return true;
  }

  private applyPlateStatic(p: Plate, line: PreparedLine): void {
    const ax = alignX(line.an);
    const ay = alignY(line.an);
    p.box.set({
      width: 'max-content',
      'font-size': '0px',
      'line-height': '0px',
      'white-space': line.wrapStyle === 2 ? 'pre' : 'pre-wrap',
      // libass breaks lines only at U+0020 and never inside a word (a too-long word overflows).
      'overflow-wrap': 'normal',
      'word-break': 'keep-all',
      'font-kerning': line.kerning ? 'auto' : 'none',
      'text-wrap': line.wrapStyle === 0 || line.wrapStyle === 3 ? 'balance' : 'wrap',
      'text-align': ax === 0 ? 'left' : ax === 1 ? 'right' : 'center',
      'transform-origin': `${ax * 100}% ${ay * 100}%`,
    });
  }

  /** Hidden `<defs>` of this line (carve filters), created on first use. */
  private defsEl(): SVGElement {
    if (!this.defs) {
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('width', '0');
      svg.setAttribute('height', '0');
      svg.style.setProperty('position', 'absolute');
      this.defs = document.createElementNS(SVG_NS, 'defs');
      svg.appendChild(this.defs);
      this.root.appendChild(svg);
    }
    return this.defs;
  }

  /** True when this line must be updated every frame. */
  get animated(): boolean {
    return this.line.animated;
  }

  /** Updates the DOM for `t` ms since line start. Static lines skip work unless `force`. */
  update(t: number, env: LineEnv, force = false): void {
    if (this.applied && !force && !this.line.animated) return;
    this.applied = true;
    const { line } = this;
    const states = evalStates(line, t, env.styles);
    const base = states[0] ?? stateFromStyle(line.style);
    const phases = line.event.fragments.map((f) => (f.karaoke ? karaokePhase(f.karaoke, t) : null));
    const anchor = this.anchorAt(t, env.layout, env.bottomInset ?? env.layout.bottomInset ?? 0);
    const rx = xRatio(base);
    this.rx = rx;
    // Coalesced synthetic lines change their anchor every frame; moving it into `transform` keeps left/top static so the
    // per-line box is not relaid out each frame (translations commute, so the matrix is identical). Ordinary lines keep
    // left/top as before (existing DOM contract/tests read them).
    const synthetic = line.event.id.startsWith('coalesced:');
    const boxCss = {
      left: synthetic ? '0px' : `${r3(anchor[0])}px`,
      top: synthetic ? '0px' : `${r3(anchor[1])}px`,
      'max-width': `${r3(maxTextWidth(line.margins, env.layout) / (rx > 0 ? rx : 1))}px`,
      // libass wraps at the margin width but never squeezes what cannot break (a drawing, one long word): the line is as wide as its
      // ink and the alignment uses that width. Without this the box clamps to max-width and an5 centres a wide drawing off by the margins.
      'min-width': 'min-content',
      transform: synthetic
        ? `translate(${r3(anchor[0])}px, ${r3(anchor[1])}px) ${boxTransformCss(line.an, rx, base.fax, base.fay)}`
        : boxTransformCss(line.an, rx, base.fax, base.fay),
    };
    if (this.vclipWrap) this.vclipW!.prop('clip-path', clipPathCss(line.event.lineTags.vclip));
    for (const p of this.plates) {
      p.frags.forEach((f, i) => f.apply(states[i], phases[i], env, base));
      p.box.set(boxCss);
    }
    const org = line.event.lineTags.org ?? anchor;
    this.layer.set({
      'transform-origin': `${r3(org[0])}px ${r3(org[1])}px`,
      transform: lineTransformCss(base),
    });
    this.rootW.prop('clip-path', this.clipCss(t));
    const fade = fadeAlphaAt(line.event.lineTags, t, line.durationMs);
    this.rootW.prop('opacity', String(r3(1 - fade / 255)));
  }

  private clipCss(t: number): string {
    const { line } = this;
    if (line.clipTransitions.length === 0) {
      if (this.staticClip === null) this.staticClip = clipPathCss(line.event.lineTags.clip);
      return this.staticClip;
    }
    return clipPathCss(clipAt(line.event.lineTags.clip, line.clipTransitions, t, line.durationMs, line.fullRect));
  }

  /** Anchor point at `t`: `\pos`/`\move`, else margins + alignment + collision shift. */
  anchorAt(t: number, layout: Size, bottomInset = layout.bottomInset ?? 0): [number, number] {
    const p = positionAt(this.line.event.lineTags, t, this.line.durationMs);
    if (p) return p;
    const a = marginAnchor(this.line.an, this.line.margins, layout, bottomInset);
    return [a[0], a[1] + this.shiftY];
  }

  /** Measured box in layout px (uses layout reads; call once after the first update). */
  measure(layout: Size, bottomInset = layout.bottomInset ?? 0): Box {
    const el = this.plates[this.plates.length - 1].box.el as HTMLElement;
    const w = el.offsetWidth * this.rx;
    const h = el.offsetHeight;
    const [x, y] = this.anchorAt(0, layout, bottomInset);
    const left = x - alignX(this.line.an) * w;
    const top = y - alignY(this.line.an) * h;
    return { left, top, right: left + w, bottom: top + h };
  }

  destroy(): void {
    this.root.remove();
  }
}

/**
 * Reuses LineView instances (and their DOM subtrees and FragmentViews) by structural shape. A view handed back with
 * `release` is detached from the DOM and handed to the next `acquire` of the same shape, rebound to the new line.
 */
export class LineViewPool {
  private readonly idle = new Map<string, LineView[]>();
  private idleCount = 0;

  constructor(private readonly maxIdle = 512) {}

  /** Idle detached views kept for reuse. */
  get size(): number { return this.idleCount; }

  acquire(line: PreparedLine): LineView {
    const key = lineViewShape(line);
    const bucket = this.idle.get(key);
    if (bucket && bucket.length > 0) {
      const view = bucket.pop()!;
      this.idleCount--;
      if (bucket.length === 0) this.idle.delete(key);
      view.rebind(line);
      return view;
    }
    return new LineView(line);
  }

  /** Detaches a view and keeps it for a later `acquire` (drops it when the pool is full). */
  release(view: LineView): void {
    view.root.remove();
    if (this.idleCount >= this.maxIdle) return;
    const key = view.shape;
    let bucket = this.idle.get(key);
    if (!bucket) this.idle.set(key, bucket = []);
    bucket.push(view);
    this.idleCount++;
  }

  clear(): void {
    for (const bucket of this.idle.values()) for (const view of bucket) view.root.remove();
    this.idle.clear();
    this.idleCount = 0;
  }
}
