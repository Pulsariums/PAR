/**
 * libass smart wrapping (`wrap_lines_naive` then `wrap_lines_rebalance` in `ass_render.c`), word by word: a row breaks at the last
 * space before the first glyph that reaches the room, then for `WrapStyle` 0 and 3 the last word of a row moves down while that
 * evens the two rows out. `width` measures a row in layout units; spaces at row ends are dropped, as libass trims them.
 */
export const wrapRows = (text: string, room: number, style: number, width: (s: string) => number): string[] => {
  const words = text.split(/[ \u00a0]+/).filter(Boolean);
  if (words.length < 2 || style === 2) return [text];
  const rows: string[][] = [];
  let row: string[] = [];
  for (const w of words) {
    if (row.length > 0 && width([...row, w].join(' ')) >= room) { rows.push(row); row = []; }
    row.push(w);
  }
  rows.push(row);
  if (style !== 1) {
    let moved = true;
    while (moved) {
      moved = false;
      for (let i = 1; i < rows.length; i++) {
        const up = rows[i - 1], down = rows[i];
        if (up.length < 2) continue;
        const l1 = width(up.join(' ')), l2 = width(down.join(' '));
        const n1 = width(up.slice(0, -1).join(' ')), n2 = width([up[up.length - 1], ...down].join(' '));
        if (Math.abs(n1 - n2) < Math.abs(l1 - l2)) { down.unshift(up.pop()!); moved = true; }
      }
    }
  }
  return rows.map((r) => r.join(' '));
};
