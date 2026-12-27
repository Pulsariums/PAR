import type { AssEvent, AssStyle, ResetOp, SetOp } from '../types/script';

interface Seen {
  border: boolean;
  blur: boolean;
  translucent: boolean;
  bordered: boolean;
  /** A border or its shadow is translucent, or an opaque box lets its shadow through. */
  layered: boolean;
}

/** Walks the ops of an event in order, tracking whether a border / blur / translucent fill can occur. */
const walk = (ev: AssEvent, style: AssStyle, styles: Map<string, AssStyle>): Seen => {
  const seen: Seen = { border: false, blur: false, translucent: false, bordered: false, layered: false };
  let cur = style;
  let bx = style.outline;
  let by = style.outline;
  let a1 = style.primaryAlpha;
  let a3 = style.outlineAlpha;
  let a4 = style.backAlpha;
  let sx = style.shadow;
  let sy = style.shadow;
  const note = (): void => {
    if (cur.borderStyle !== 3) seen.bordered = true;
    if (bx > 0 || by > 0) seen.border = true;
    if (a1 !== 0) seen.translucent = true;
    const shadow = sx !== 0 || sy !== 0;
    if (cur.borderStyle === 3 ? shadow && a3 !== 0 : (bx > 0 || by > 0) && (a3 !== 0 || (shadow && a4 !== 0))) seen.layered = true;
  };
  const set = (op: SetOp): void => {
    const v = op.value === null ? null : Number(op.value);
    if (op.key === 'xbord') bx = v === null ? cur.outline : v;
    else if (op.key === 'ybord') by = v === null ? cur.outline : v;
    else if (op.key === 'a1') a1 = v === null ? cur.primaryAlpha : v;
    else if (op.key === 'a3') a3 = v === null ? cur.outlineAlpha : v;
    else if (op.key === 'a4') a4 = v === null ? cur.backAlpha : v;
    else if (op.key === 'xshad') sx = v === null ? cur.shadow : v;
    else if (op.key === 'yshad') sy = v === null ? cur.shadow : v;
    else if ((op.key === 'blur' || op.key === 'be') && v !== null && v > 0) seen.blur = true;
  };
  const reset = (op: ResetOp): void => {
    cur = op.style === null ? style : styles.get(op.style) ?? style;
    bx = by = cur.outline;
    a1 = cur.primaryAlpha;
    a3 = cur.outlineAlpha;
    a4 = cur.backAlpha;
    sx = sy = cur.shadow;
  };
  // The state is noted once per fragment and after each `\t` (its target), never between the ops of
  // one block: `{\bord0\blur3}` passes through "border from the style" without ever drawing it.
  for (const f of ev.fragments) {
    for (const op of f.ops) {
      if (op.type === 'set') set(op);
      else if (op.type === 'r') reset(op);
      else {
        // The state a `\t` starts from is drawn too.
        note();
        for (const o of op.ops) {
          if (o.type === 'set') set(o);
          else reset(o);
        }
        note();
      }
    }
    note();
  }
  return seen;
};

/**
 * True when an event must be drawn as plates (shadow / outline / fill, see `render/plates.ts`):
 * it can have a border and either `\blur`/`\be` (libass blurs the outline bitmap and leaves the fill
 * sharp), a fill that can be translucent (libass cuts the glyph out of the outline) or a translucent
 * border / shadow. BorderStyle 3 needs them only when its box lets the box shadow through. Decided once per event from its tags and the styles it can reach
 * (`\t` targets count as reachable).
 */
export const isPlated = (ev: AssEvent, style: AssStyle, styles: Map<string, AssStyle>): boolean => {
  const s = walk(ev, style, styles);
  return s.layered || (s.bordered && s.border && (s.blur || s.translucent));
};
