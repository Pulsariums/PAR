/** RGBA pixels (an ImageData, or the same shape without the DOM class). */
export interface Rgba { data: Uint8ClampedArray; width: number; height: number }

export interface DiffResult { mean: number; over8: number; image: Rgba }

/** Composites RGBA over black in place (libass leaves empty pixels transparent; the PAR capture is already over black). */
export const overBlack = <T extends Rgba>(img: T): T => {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3]! / 255;
    d[i] = d[i]! * a; d[i + 1] = d[i + 1]! * a; d[i + 2] = d[i + 2]! * a; d[i + 3] = 255;
  }
  return img;
};

/**
 * Pixel difference of two same-size opaque frames: mean absolute channel difference (0-255), the share of pixels whose largest
 * channel difference is over 8 (%), and a picture: grey for small differences (x4), red where a pixel differs by more than 8.
 */
export const diffFrames = (a: Rgba, b: Rgba): DiffResult => {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`size ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  const n = a.width * a.height, x = a.data, y = b.data;
  const out: Rgba = { data: new Uint8ClampedArray(x.length), width: a.width, height: a.height };
  const o = out.data;
  let sum = 0, over = 0;
  for (let i = 0; i < x.length; i += 4) {
    const dr = Math.abs(x[i]! - y[i]!), dg = Math.abs(x[i + 1]! - y[i + 1]!), db = Math.abs(x[i + 2]! - y[i + 2]!);
    sum += dr + dg + db;
    const m = Math.max(dr, dg, db);
    if (m > 8) { over++; o[i] = 230; o[i + 1] = 40; o[i + 2] = 40; } else { const v = m * 4; o[i] = v; o[i + 1] = v; o[i + 2] = v; }
    o[i + 3] = 255;
  }
  return { mean: Math.round((sum / (n * 3)) * 1000) / 1000, over8: Math.round((over / n) * 10000) / 100, image: out };
};
