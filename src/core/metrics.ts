import type { ResolvedLayout } from '../layout/resolve';
import { canvasSupported } from '../canvas/raster';
import type { CanvasStats } from '../canvas/types';
import type { PARMetrics, Rect, RenderMetrics } from '../types/options';
import type { LateFrameSnapshot } from './FrameStats';

export interface RenderTiming {
  late: LateFrameSnapshot;
  loadLate: number;
}

const EMPTY_FRAME_GAP = { p50: 0, p95: 0, samples: 0 };
const EMPTY_DRAW = { p50: 0, p95: 0, max: 0, samples: 0 };

export interface Geometry {
  region: Rect;
  scale: { x: number; y: number };
  layout: ResolvedLayout;
}

/** Virtual (layout) and real (region) size side by side, plus the old flat fields (`layout`, `scaleX`, `scaleY`, `region`). */
export const buildMetrics = (g: Geometry, live: Pick<PARMetrics, 'time' | 'activeLines' | 'running' | 'render'>): PARMetrics => ({
  region: { ...g.region }, layout: { ...g.layout.size }, scaleX: g.scale.x, scaleY: g.scale.y,
  layoutSize: { ...g.layout.size }, regionSize: { width: g.region.width, height: g.region.height }, scale: { ...g.scale },
  layoutSource: g.layout.source, layoutDerived: g.layout.derived, ...live,
});

export const renderMetrics = (
  r: { canvas: CanvasStats; domLines: number; canvasLines: number; stripLines?: number; stalls: number; stallMs: number }, mode: RenderMetrics['mode'], frameMs: RenderMetrics['frameMs'], timing?: RenderTiming,
): RenderMetrics => ({
  mode, canvasSupported: canvasSupported(), domLines: r.domLines, canvasLines: r.canvasLines, stripLines: r.stripLines ?? 0, canvasRuns: r.canvas.runs, runsMerged: r.canvas.runsMerged,
  drawn: r.canvas.drawn, fillMpx: r.canvas.fillMpx, shed: r.canvas.shed, shedBudgetMpx: r.canvas.shedBudgetMpx,
  sprites: r.canvas.sprites, spriteBytes: r.canvas.spriteBytes, spriteHits: r.canvas.spriteHits, spriteMisses: r.canvas.spriteMisses,
  prewarmed: r.canvas.prewarmed, workers: r.canvas.workers, workerBuilt: r.canvas.workerBuilt, planQueued: r.canvas.planQueued, planLeadMs: r.canvas.leadMs, evictions: r.canvas.evictions, missing: r.canvas.missing, missedTotal: r.canvas.missedTotal, held: r.canvas.held, pending: r.canvas.pending, readyMs: r.canvas.readyMs, deficitMs: r.canvas.deficitMs, buildRate: r.canvas.rate, stalls: r.stalls, stallMs: Math.round(r.stallMs), compositeMs: r.canvas.compositeMs, gpuDrawn: r.canvas.gpuDrawn, offGpu: r.canvas.offGpu, offGpuWhy: r.canvas.offGpuWhy, detailDropped: r.canvas.detailDropped, skipped: r.canvas.skipped, frameMs,
  lateFrames: timing?.late.lateFrames ?? 0, late1Frames: timing?.late.late1Frames ?? 0, maxLateMs: timing?.late.maxLateMs ?? 0,
  frameGap: timing?.late.frameGap ?? EMPTY_FRAME_GAP, drawMs: timing?.late.drawMs ?? EMPTY_DRAW, frameBudgetMs: timing?.late.frameBudgetMs ?? 0,
  loadLate: Math.round((timing?.loadLate ?? 0) * 1000) / 1000,
});
