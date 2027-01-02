/** True when [a,b) has only characters <= 32 (ASS whitespace); non-ASCII spaces count as text. */
const isBlankRange = (s: string, a: number, b: number): boolean => {
  for (let i = a; i < b; i++) if (s.charCodeAt(i) > 32) return false;
  return true;
};

/**
 * A line drawn only with `\p<level>` drawings needs no font: true when every non-blank text run is in drawing mode
 * (a block's `\p0`/`\r` leaves it). Conservative: any `\t`, unclosed block or text while not drawing => false, so the
 * exact `parseText` path handles it. Avoids parsing every drawing line's tags just to learn it has no text.
 */
export const isDrawingOnlyText = (text: string): boolean => {
  let i = 0, drawing = false, sawDrawing = false;
  const n = text.length;
  while (i < n) {
    const open = text.indexOf('{', i);
    if (open === -1) {
      if (!drawing && !isBlankRange(text, i, n)) return false;
      break;
    }
    if (!drawing && !isBlankRange(text, i, open)) return false;
    const close = text.indexOf('}', open + 1);
    if (close === -1) return false;
    let j = open + 1;
    while (j < close) {
      const bs = text.indexOf('\\', j);
      if (bs === -1 || bs >= close) break;
      const c = text.charCodeAt(bs + 1);
      if (c === 116) return false; // \t: animated tags are left to the exact parser
      if (c === 112) {
        let q = bs + 2;
        const d = q < close ? text.charCodeAt(q) : -1;
        if (d >= 48 && d <= 57) {
          let v = 0;
          while (q < close) {
            const dd = text.charCodeAt(q);
            if (dd < 48 || dd > 57) break;
            v = v * 10 + (dd - 48);
            q++;
          }
          drawing = v > 0;
          if (drawing) sawDrawing = true;
          j = q;
          continue;
        }
      } else if (c === 114) { // \r resets the style and leaves drawing mode
        drawing = false;
      }
      j = bs + 2;
    }
    i = close + 1;
  }
  return sawDrawing && drawing;
};
