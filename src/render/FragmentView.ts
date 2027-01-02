import type { KaraokePhase } from '../anim/Karaoke';
import type { TextState } from '../anim/State';
import { drawingBounds } from '../parser/DrawingParser';
import type { Fragment } from '../types/script';

import { beFn, blurFilter, blurSigma } from './blur';
import { cssColor } from './color';
import { CssWriter, SVG_NS, span } from './dom';
import { displayText } from './displayText';
import { drawingToPath } from './drawingPath';
import { platePaint, type PlatePaint, type Role } from './plates';
import { plateTextCss } from './platesCss';
import { SvgFilter } from './svgFilter';
import { boxShadowCss, fontCss, fontPx, paintCss, ringOf, xRatio, type Css, type StyleEnv } from './textCss';
import type { Resolved } from '../fonts/resolver';

const EPS = 1e-4;
const px = (n: number): string => `${Math.round(n * 1000) / 1000}px`;

/**
 * DOM for one fragment in one plate (`role`, see `plates.ts`), built once. `apply()` writes only
 * changed properties. Text => `<span>` (plus a clipped overlay for `\kf`); drawing => `<span><svg><g><path>`.
 */
export class FragmentView {
  readonly el: HTMLSpanElement;
  private w: CssWriter;
  private overlay: CssWriter | null = null;
  private svg: CssWriter | null = null;
  private g: CssWriter | null = null;
  private path: CssWriter | null = null;
  private readonly size: [number, number] = [0, 0];
  private fxCarve: SvgFilter | null = null;
  private fxBlur: SvgFilter | null = null;
  /** Display text and the `\kf` overlay element (both carry the glyph-fallback runs). */
  private text = '';
  private pathD: string | null = null;
  private ovEl: HTMLSpanElement | null = null;
  /** Glyph-fallback runs for the current face (see `applyRuns`): spans sized by their own face, and the size they were set for. */
  private runsKey: string | null = null;
  private runSpans: Array<{ el: HTMLSpanElement; ratio: number }> = [];
  private runSize = -1;

  /** `defs` creates the line's hidden SVG `<defs>` on first use (SVG filters live there). */
  constructor(private frag: Fragment, wrapStyle: number, private readonly role: Role = 'all', private readonly defs?: () => SVGElement) {
    this.el = span('par-frag');
    this.w = new CssWriter(this.el);
    if (frag.drawingScale > 0) {
      this.buildDrawing();
      return;
    }
    if (frag.karaoke?.type === 'kf' && (role === 'all' || role === 'fill')) {
      const ov = span('par-kf');
      ov.setAttribute('aria-hidden', 'true');
      this.resetOverlayBase(ov);
      this.el.appendChild(ov);
      this.ovEl = ov;
      this.overlay = new CssWriter(ov);
    }
    this.setText(frag, wrapStyle);
  }

  /**
   * Rebinds this already-built fragment DOM to another fragment of the same structure (drawing vs text, and `\kf` overlay
   * presence; see `lineViewShape`). Every cached style/state is reset so the result matches a freshly built view.
   */
  rebind(frag: Fragment, wrapStyle: number): void {
    this.frag = frag;
    this.fxCarve = null;
    this.fxBlur = null;
    this.runsKey = null;
    this.runSpans.length = 0;
    this.runSize = -1;
    if (this.svg) {
      // A plain drawing fragment (role all, never plated) writes every property it owns in applyDrawing/applyLocalTransform,
      // so an unchanged path can keep its CssWriter cache and DOM styles: dense frame-by-frame strip lines only change
      // their clip/transform, and skipping the attribute reset avoids rewriting ~15 unchanged properties per line per frame.
      if (this.role === 'all' && !frag.karaoke && frag.drawingScale > 0) {
        const d = (frag.drawing ? drawingToPath(frag.drawing) : '') || 'M 0 0';
        if (d !== this.pathD) this.setDrawing(frag);
        return;
      }
      this.el.removeAttribute('style');
      this.w = new CssWriter(this.el);
      this.w.set({ 'font-size': '0px', 'line-height': '0px' });
      this.setDrawing(frag);
      return;
    }
    if (this.ovEl) {
      this.resetOverlayBase(this.ovEl);
      this.overlay = new CssWriter(this.ovEl);
    }
    this.el.removeAttribute('style');
    this.w = new CssWriter(this.el);
    this.setText(frag, wrapStyle);
  }

  private resetOverlayBase(ov: HTMLSpanElement): void {
    ov.textContent = '';
    ov.removeAttribute('style');
    ov.style.setProperty('position', 'absolute');
    ov.style.setProperty('left', '0');
    ov.style.setProperty('top', '0');
    ov.style.setProperty('white-space', 'inherit');
  }

  private setText(frag: Fragment, wrapStyle: number): void {
    const text = displayText(frag.text, wrapStyle);
    this.text = text;
    this.runsKey = null;
    this.runSpans.length = 0;
    this.runSize = -1;
    if (this.ovEl) {
      this.el.textContent = text;
      this.ovEl.textContent = text;
      this.el.appendChild(this.ovEl);
    } else this.el.textContent = text;
  }

  private buildDrawing(): void {
    const svg = document.createElementNS(SVG_NS, 'svg');
    const g = document.createElementNS(SVG_NS, 'g');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('paint-order', 'stroke');
    svg.style.setProperty('overflow', 'visible');
    svg.style.setProperty('display', 'inline-block');
    g.appendChild(path);
    svg.appendChild(g);
    this.el.appendChild(svg);
    this.svg = new CssWriter(svg);
    this.g = new CssWriter(g);
    this.path = new CssWriter(path);
    this.w.set({ 'font-size': '0px', 'line-height': '0px' });
    this.setDrawing(this.frag);
  }

  private setDrawing(frag: Fragment): void {
    const cmds = frag.drawing ?? [];
    const d = drawingToPath(cmds) || 'M 0 0';
    this.pathD = d;
    this.path!.attr('d', d);
    const b = drawingBounds(cmds);
    // libass: advance = control-box width, ascent = control-box height, and the drawing keeps its own coordinates from the box's
    // top-left (`ass_outline_construct`, `get_outline_glyph`), so ink outside 0..size sticks out of the box.
    if (b) this.size.splice(0, 2, Math.max(0, b[2] - b[0]), Math.max(0, b[3] - b[1]));
    else this.size.splice(0, 2, 0, 0);
  }

  /** `base` is the state the line-level transform was built from (first fragment). */
  apply(st: TextState, phase: KaraokePhase | null, env: StyleEnv, base: TextState): void {
    if (this.svg) this.applyDrawing(st, phase, env);
    else this.applyText(st, phase, env);
    this.applyLocalTransform(st, base);
  }

  /** Plated roles other than the fill plate are hidden under BorderStyle 3 (box and text are one bitmap). */
  private plated(st: TextState): boolean {
    return this.role !== 'all' && st.style.borderStyle !== 3;
  }

  private paint(st: TextState, phase: KaraokePhase | null, env: StyleEnv, kf: boolean): PlatePaint | null {
    if (!this.plated(st) || this.role === 'all') return null;
    return platePaint(this.role, st, phase, env, kf);
  }

  /**
   * Filter of this fragment. Any `\blur` goes through the SVG filter (see `svgFilter.ts`) when the line can host a `<defs>`: the SVG
   * filter pins `color-interpolation-filters: sRGB`, so DOM, the anisotropic/stretch case and the canvas path (`ctx.filter` blur is
   * sRGB too) all blur in the same colour space instead of the CSS `blur()` default. Carving the glyph out of a translucent-fill
   * plate and anisotropic blur (stretched text) also need the SVG filter. Without a `<defs>` host there is nowhere to put the filter,
   * so the fragment falls back to the CSS chain. `\be` stays CSS (it is in device pixels, not a layout-unit gaussian).
   */
  private filterOf(st: TextState, blur: number, be: number, carve: string | null, env: StyleEnv): string {
    const bsc = env.blurScale ?? 1;
    const s = blurSigma(blur, bsc);
    const ratio = xRatio(st);
    const aniso = s > 0 && ratio > 0 && Math.abs(ratio - 1) > 1e-3;
    if (this.defs && (carve !== null || s > 0)) {
      const fx = carve !== null
        ? (this.fxCarve ??= new SvgFilter(this.defs(), true))
        : (this.fxBlur ??= new SvgFilter(this.defs(), false));
      fx.set(aniso ? s / ratio : s, s, carve ?? undefined);
      return [`url(#${fx.id})`, ...beFn(be)].join(' ');
    }
    return blurFilter(blur, be, bsc);
  }

  private applyText(st: TextState, phase: KaraokePhase | null, env: StyleEnv): void {
    const kf = this.overlay !== null && phase !== null;
    const p = this.paint(st, phase, env, kf);
    let css: Css;
    if (p) css = { ...fontCss(st, env), ...plateTextCss(p, this.filterOf(st, p.blur, p.be, p.carve, env), ringOf(st, env, p.border)) };
    else if (this.role === 'all' || this.role === 'fill') {
      css = { ...fontCss(st, env), ...paintCss(st, phase, env, kf, this.role === 'all') };
      css.filter = this.filterOf(st, st.blur, st.be, null, env);
    }
    else if (this.role === 'shadow') css = { ...fontCss(st, env), ...boxShadowCss(st, env), filter: this.filterOf(st, st.blur, st.be, null, env) };
    else css = { ...fontCss(st, env), visibility: 'hidden' };
    if (kf) css.position = 'relative';
    this.w.set(css);
    this.applyRuns(st, env);
    if (this.overlay && phase) {
      this.overlay.set({
        color: cssColor(st.c1, st.a1),
        '-webkit-text-stroke-width': '0px',
        'text-shadow': 'none',
        padding: css.padding ?? '0px',
        'text-decoration-line': css['text-decoration-line'],
        'clip-path': `inset(0 ${Math.round((1 - phase.fill) * 10000) / 100}% 0 0)`,
      });
    }
  }

  /**
   * libass glyph fallback: code points the resolved face does not map come from another loaded face that maps them, sized by that
   * face's own ascent+descent (the browser would draw them in its fallback font at the primary face's CSS size: a decorative Latin
   * font with tall metrics made the kanji of a karaoke line visibly smaller than libass). Only runs that need it get a span.
   */
  private applyRuns(st: TextState, env: StyleEnv): void {
    const fonts = env.fonts;
    if (!fonts.fallback || !this.text) return;
    const r = fonts.resolve(st.fn, st.b, st.i);
    const key = `${r.faceId}\0${st.b}\0${st.i}`;
    if (key !== this.runsKey) {
      const first = this.runsKey === null;
      this.runsKey = key;
      this.runSize = -1;
      const runs: Array<{ text: string; res: Resolved | null }> = [];
      for (const ch of this.text) {
        const res = r.faceId === null ? null : fonts.fallback(r.faceId, ch.codePointAt(0)!, st.b, st.i);
        const last = runs[runs.length - 1];
        if (last && (last.res === res || (last.res !== null && res !== null && last.res.family === res.family))) last.text += ch;
        else runs.push({ text: ch, res });
      }
      const plain = runs.every((x) => x.res === null);
      if (plain && first) return; // the constructor already wrote the plain text
      this.runSpans = [];
      const nodes = (): Node[] => runs.map((x) => {
        if (!x.res) return document.createTextNode(x.text);
        const e = span('par-fb');
        e.textContent = x.text;
        e.style.setProperty('font-family', x.res.family);
        e.style.setProperty('font-weight', String(x.res.weight));
        e.style.setProperty('font-style', x.res.italic ? 'italic' : 'normal');
        this.runSpans.push({ el: e, ratio: x.res.ratio });
        return e;
      });
      this.el.replaceChildren(...nodes(), ...(this.ovEl ? [this.ovEl] : []));
      if (this.ovEl) this.ovEl.replaceChildren(...nodes());
    }
    const size = fontPx(st);
    if (size !== this.runSize) {
      this.runSize = size;
      for (const x of this.runSpans) x.el.style.setProperty('font-size', px(size * x.ratio));
    }
  }

  private applyDrawing(st: TextState, phase: KaraokePhase | null, env: StyleEnv): void {
    const s = st.fscy / 100 / Math.pow(2, this.frag.drawingScale - 1);
    const bs = env.borderScale;
    const bord = Math.max(st.xbord, st.ybord) * bs;
    const p = this.paint(st, phase, env, false);
    const primary = phase === null || phase.fill >= 1;
    const filters: string[] = [];
    if (p) {
      filters.push(this.filterOf(st, p.blur, p.be, p.carve, env));
    } else {
      if (st.xshad !== 0 || st.yshad !== 0) {
        filters.push(`drop-shadow(${px(st.xshad * bs)} ${px(st.yshad * bs)} 0 ${cssColor(st.c4, st.a4)})`);
      }
      filters.push(this.filterOf(st, st.blur, st.be, null, env));
    }
    this.svg!.set({
      width: px(this.size[0] * s),
      height: px(this.size[1] * s),
      'vertical-align': px(-st.pbo * s),
      filter: filters.filter((f) => f !== 'none').join(' ') || 'none',
    });
    this.g!.attr('transform', `scale(${Math.round(s * 1e5) / 1e5})`);
    if (p) {
      this.w.set({ opacity: String(p.opacity), visibility: p.visible ? 'visible' : 'hidden', position: 'relative', left: px(p.dx), top: px(p.dy) });
      const w = s > 0 ? p.strokeWidth / s : 0;
      this.path!.attr('fill', p.fill);
      this.path!.attr('stroke', w > 0 ? p.stroke : 'none');
      this.path!.attr('stroke-width', String(Math.round(w * 1000) / 1000));
      return;
    }
    this.path!.attr('fill', primary ? cssColor(st.c1, st.a1) : cssColor(st.c2, st.a2));
    const outline = bord > 0 && s > 0 && (phase === null || phase.outline);
    this.path!.attr('stroke', outline ? cssColor(st.c3, st.a3) : 'none');
    this.path!.attr('stroke-width', outline ? String(Math.round(((bord * 2) / s) * 1000) / 1000) : '0');
  }

  /** Per-fragment deviation from the line transform: x-scale ratio and rotation deltas. */
  private applyLocalTransform(st: TextState, base: TextState): void {
    const r = xRatio(base) > 0 ? xRatio(st) / xRatio(base) : 1;
    const parts: string[] = [];
    const scaled = Math.abs(r - 1) > EPS;
    if (scaled) parts.push(`scaleX(${Math.round(r * 1e5) / 1e5})`);
    const dz = st.frz - base.frz;
    const dx = st.frx - base.frx;
    const dy = st.fry - base.fry;
    if (Math.abs(dy) > EPS) parts.push(`rotateY(${dy}deg)`);
    if (Math.abs(dx) > EPS) parts.push(`rotateX(${dx}deg)`);
    if (Math.abs(dz) > EPS) parts.push(`rotateZ(${-dz}deg)`);
    const block = parts.length > 0 || this.overlay !== null || this.svg !== null;
    this.w.set({
      display: block ? 'inline-block' : 'inline',
      transform: parts.join(' ') || 'none',
      'transform-origin': scaled ? '0 50%' : '50% 50%',
    });
    // A transform does not change layout width: compensate the advance of x-scaled fragments.
    this.w.prop('margin-right', scaled ? px(this.el.offsetWidth * (r - 1)) : '0px');
  }
}
