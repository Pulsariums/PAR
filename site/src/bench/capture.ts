/**
 * Reads the pixels PAR put on screen. PAR draws with DOM, SVG and canvas, which a page cannot read back, so:
 *  - a headless driver (tools/site-bench) installs `window.__parBenchGrab(rect)`, which returns a PNG screenshot of the rectangle;
 *  - otherwise the page asks the browser to share this tab (Chromium: getDisplayMedia + Region / Element Capture).
 */
export interface Grabber { grab(el: HTMLElement): Promise<ImageData>; close(): void }

type DriverGrab = (rect: { x: number; y: number; width: number; height: number }) => Promise<string>;

const decode = async (blob: Blob, w?: number, h?: number): Promise<ImageData> => {
  const bmp = await createImageBitmap(blob);
  const c = new OffscreenCanvas(w ?? bmp.width, h ?? bmp.height);
  const x = c.getContext('2d')!;
  x.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return x.getImageData(0, 0, c.width, c.height);
};

/** The element's inside (its border left out): the area PAR draws in. */
const inner = (el: HTMLElement): { x: number; y: number; width: number; height: number } => {
  const r = el.getBoundingClientRect();
  return { x: r.left + el.clientLeft, y: r.top + el.clientTop, width: el.clientWidth, height: el.clientHeight };
};

const driverGrabber = (fn: DriverGrab): Grabber => ({
  async grab(el) {
    const r = inner(el);
    const png = await fn({ x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height });
    const bin = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    return decode(new Blob([bin], { type: 'image/png' }));
  },
  close() { /* nothing held */ },
});

interface Targeted { RestrictionTarget?: { fromElement(e: Element): Promise<unknown> }; CropTarget?: { fromElement(e: Element): Promise<unknown> } }
type TrackTo = MediaStreamTrack & { restrictTo?(t: unknown): Promise<void>; cropTo?(t: unknown): Promise<void> };

const nextFrame = (v: HTMLVideoElement): Promise<void> => new Promise((done) => {
  const rv = v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
  if (rv.requestVideoFrameCallback) rv.requestVideoFrameCallback(() => done()); else setTimeout(done, 100);
});

/** Tab capture cropped to `el`. Must be called from a click (the browser asks the person to share). */
export const tabGrabber = async (el: HTMLElement): Promise<Grabber> => {
  const md = navigator.mediaDevices as MediaDevices & { getDisplayMedia(o: object): Promise<MediaStream> };
  if (!md?.getDisplayMedia) throw new Error('getDisplayMedia unavailable');
  const stream = await md.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: false, preferCurrentTab: true, selfBrowserSurface: 'include' });
  const track = stream.getVideoTracks()[0] as TrackTo;
  const g = globalThis as unknown as Targeted;
  let cropped = false;
  try {
    if (g.RestrictionTarget && track.restrictTo) { await track.restrictTo(await g.RestrictionTarget.fromElement(el)); cropped = true; }
    else if (g.CropTarget && track.cropTo) { await track.cropTo(await g.CropTarget.fromElement(el)); cropped = true; }
  } catch { cropped = false; }
  const v = document.createElement('video');
  v.muted = true; v.srcObject = stream; await v.play();
  return {
    async grab(target) {
      await nextFrame(v); await nextFrame(v);
      const box = target.getBoundingClientRect();
      const r = inner(target);
      const c = new OffscreenCanvas(1, 1);
      // Cropped: the stream is the element's border box. Whole tab: the stream is the viewport. Either way cut out the inside.
      const ox = cropped ? box.left : 0, oy = cropped ? box.top : 0;
      const sx = v.videoWidth / (cropped ? box.width : innerWidth), sy = v.videoHeight / (cropped ? box.height : innerHeight);
      c.width = Math.round(r.width * sx); c.height = Math.round(r.height * sy);
      c.getContext('2d')!.drawImage(v, (r.x - ox) * sx, (r.y - oy) * sy, r.width * sx, r.height * sy, 0, 0, c.width, c.height);
      return c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
    },
    close() { stream.getTracks().forEach((tr) => tr.stop()); v.srcObject = null; },
  };
};

/** The driver's grabber when a driver runs the page; null otherwise. */
export const driverGrab = (): Grabber | null => {
  const fn = (globalThis as { __parBenchGrab?: DriverGrab }).__parBenchGrab;
  return typeof fn === 'function' ? driverGrabber(fn) : null;
};
