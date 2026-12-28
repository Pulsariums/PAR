import type JASSUB from 'jassub';

const checksum = (d: ArrayLike<number>): number => {
  let h = 2166136261;
  for (let i = 0; i < d.length; i += 7) h = Math.imul(h ^ d[i]!, 16777619);
  return h >>> 0;
};

/**
 * libass (through JASSUB, its WebAssembly build) as the reference picture. Loaded on first use only, so the page does not
 * download 1.5 MB of WebAssembly unless a comparison runs. Renders a time to RGBA at a given size, transparent where empty.
 */
export class Libass {
  private constructor(private readonly j: JASSUB, private readonly canvas: HTMLCanvasElement) {}

  static async open(script: string, fonts: readonly Uint8Array[]): Promise<Libass> {
    const { default: Jassub } = await import('jassub');
    const canvas = document.createElement('canvas');
    canvas.width = 2; canvas.height = 2;
    canvas.style.cssText = 'position:fixed;left:-10px;top:-10px;width:2px;height:2px;pointer-events:none';
    document.body.append(canvas);
    const j = new Jassub({ canvas, subContent: script, queryFonts: false });
    await j.ready;
    if (fonts.length) await j.renderer.addFonts(fonts.map((f) => f.slice()));
    return new Libass(j, canvas);
  }

  private size = '';

  /** RGBA of the frame at `t` seconds, `w`×`h` device pixels. */
  async frame(t: number, w: number, h: number): Promise<ImageData> {
    const key = `${w}x${h}`;
    if (key !== this.size) {
      this.size = key;
      // The first render at a size sets libass' frame size (canvas-only: no storage size, as JASSUB itself does).
      await this.j.manualRender({ expectedDisplayTime: performance.now(), width: w, height: h, mediaTime: t });
      await this.j.renderer._resizeCanvas(w, h, 0, 0);
    }
    // Fonts load asynchronously inside JASSUB: a frame can come out empty or in the fallback face first. Render until two
    // renders in a row are identical (at most ~3 s), so the reference never depends on how fast a font arrived.
    let prev = -1;
    for (let i = 0; i < 30; i++) {
      const r = await this.j.renderer._drawCapture(t);
      if (!r || r.width !== w || r.height !== h) throw new Error('libass returned no frame');
      const sum = checksum(r.data);
      if (sum === prev) return new ImageData(new Uint8ClampedArray(r.data), w, h);
      prev = sum;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error('libass frame did not settle');
  }

  async close(): Promise<void> {
    await this.j.destroy();
    this.canvas.remove();
  }
}
