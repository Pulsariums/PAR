/**
 * What one frame sent through the 2D context instead of the GPU batch: text drawn while its sprite is not built yet (`fb`), and
 * sprites the batch cannot take (`d2`), each with how many carried a `ctx.filter` blur and the device area those blurs filtered.
 * A 2D blur is rasterised in the GPU process when the page draws, outside the frame's own timer, so only an area bound limits it.
 */
export interface TwoD { fb: number; fbBlur: number; d2: number; d2Blur: number; blurPx: number; ups: number; upPx: number; resets: number; made: number; moved: number; runs: number; taps: number; pre: number; parts: number; shown: number; why: Record<string, number> }

export const twoD = (): TwoD => ({ fb: 0, fbBlur: 0, d2: 0, d2Blur: 0, blurPx: 0, ups: 0, upPx: 0, resets: 0, made: 0, moved: 0, runs: 0, taps: 0, pre: 0, parts: 0, shown: 0, why: {} });

export const resetTwoD = (t: TwoD): void => { t.fb = 0; t.fbBlur = 0; t.d2 = 0; t.d2Blur = 0; t.blurPx = 0; t.ups = 0; t.upPx = 0; t.resets = 0; t.made = 0; t.moved = 0; t.runs = 0; t.taps = 0; t.pre = 0; t.parts = 0; t.shown = 0; t.why = {}; };

/** Counts one item drawn by the 2D context, by why the GPU batch did not take it (diagnostics). */
export const why2d = (t: TwoD, reason: string): void => { t.why[reason] = (t.why[reason] ?? 0) + 1; };

/** Blurred fallback text a frame may filter, in device px: past it the rest waits a frame for its bitmaps. */
export const FALLBACK_BLUR_PX = 400_000;

/** Test hooks: `__PAR_DIAG` receives each frame's counts; `__PAR_SKIP2D` leaves out every 2D draw (to measure what they cost). */
const g = globalThis as { __PAR_DIAG?: TwoD[]; __PAR_SKIP2D?: boolean; __PAR_PRESENT?: boolean };
export const publishTwoD = (t: TwoD): void => { if (g.__PAR_DIAG) g.__PAR_DIAG.push({ ...t }); };
export const skip2d = (): boolean => g.__PAR_SKIP2D === true;
/** Test switch: false lays a GPU-only run onto its 2D canvas as before instead of showing the batch's bitmap. */
export const presentOn = (): boolean => g.__PAR_PRESENT !== false;
