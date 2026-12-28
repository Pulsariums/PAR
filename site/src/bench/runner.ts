import { VERSION } from '../../../src/index';

import { diffFrames, overBlack, type Rgba } from './diff';
import type { Grabber } from './capture';
import { Libass } from './libass';
import type { Region } from './regions';
import { SCHEMA, type BenchResult, type CompareRecord, type RunRecord } from './result';
import { Sampler, type Frame } from './sampler';
import { collectEnv } from './env';
import type { Stage } from './stage';
import { medianRun, summarize } from './summary';
import type { Variant } from './variants';

/** What the page knows about the loaded files. */
export interface Inputs {
  text: string;
  sha: string;
  fonts: Uint8Array[];
  events: number;
  durationS: number;
  layout: [number, number];
  video: { width: number; height: number } | null;
  missingFonts: string[];
}

export interface RunConfig { regions: Region[]; variants: Variant[]; repeat: number; compareFrames: number }

/** One frame of the libass comparison, with its pictures for the page. */
export interface CompareShot extends CompareRecord { par: Rgba; lib: Rgba; diff: Rgba }

export type Progress =
  | { k: 'load'; label: string } | { k: 'play'; label: string; cur: number; end: number } | { k: 'cmp'; label: string; i: number; n: number };

export interface Hooks { progress(p: Progress): void; signal: AbortSignal; grabber: Grabber | null; grabberError: string | null; live?: (f: Frame) => void }

/** Seconds of normal playback before a region's start: the region is reached the way a viewer reaches it, not by a cold jump into it. */
export const LEAD_S = 3;

const frame = (): Promise<number> => new Promise((r) => requestAnimationFrame(r));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export const regionLabel = (r: { start: number; end: number }, fmt: (t: number) => string): string => `${fmt(r.start)}–${fmt(r.end)}`;

/** Times of `n` comparison frames spread over a region, each in the middle of a video frame. */
export const sampleTimes = (r: { start: number; end: number }, n: number, fps: number): number[] =>
  Array.from({ length: n }, (_, i) => {
    const x = r.start + ((i + 0.5) * (r.end - r.start)) / n;
    return Math.round(((Math.floor(x * fps) + 0.5) / fps) * 1e4) / 1e4;
  });

/** Waits until PAR has every sprite of the shown frame (or 5 s pass). */
const settle = async (stage: Stage): Promise<void> => {
  const t0 = performance.now();
  let calm = 0;
  while (performance.now() - t0 < 5000) {
    await frame();
    const r = stage.par!.getMetrics().render;
    calm = r.pending === 0 && r.missing === 0 ? calm + 1 : 0;
    if (calm >= 4) break;
  }
  await sleep(50);
};

/** Plays one region once on a fresh renderer and returns its numbers. */
const playRegion = async (stage: Stage, region: Region, variant: Variant, label: string, hooks: Hooks) => {
  hooks.progress({ k: 'load', label });
  const tStart = performance.now();
  const par = await stage.rebuild(variant);
  const startMs = Math.round(performance.now() - tStart);
  stage.pause();
  // Seek to picture: from asking for the lead-in time to PAR's first presented frame there.
  const from = Math.max(0, region.start - LEAD_S);
  par.setDiagnostics(true);
  const tSeek = performance.now();
  await stage.seek(from);
  let seekMs: number | null = null;
  while (performance.now() - tSeek < 5000) {
    const d = par.getDiagnostics();
    if (d && d.presented && Math.abs(d.media - from) < 0.05) { seekMs = Math.round(performance.now() - tSeek); break; }
    await frame();
  }
  await frame(); await sleep(300);
  const sampler = new Sampler(par, () => stage.time, () => stage.frameMedia, stage.hasVideo ? stage.video : null);
  sampler.onFrame = hooks.live ?? null;
  sampler.start();
  stage.play();
  const limit = performance.now() + ((region.end - from) * 3 + 15) * 1000;
  let shown = 0;
  while (!hooks.signal.aborted && stage.time < region.end && performance.now() < limit) {
    await frame();
    if (performance.now() - shown > 250) { shown = performance.now(); hooks.progress({ k: 'play', label, cur: stage.time, end: region.end }); }
    if (stage.hasVideo && stage.video.ended) break;
  }
  stage.pause();
  return summarize(sampler.stop(), region.start, region.end, stage.fps, seekMs, startMs);
};

/**
 * The whole measurement: every setting × region × repeat on a fresh renderer, then (setting A only) the libass comparison frames.
 * Deterministic in what it does: the same files and config always run the same steps in the same order.
 */
export const runBench = async (stage: Stage, inputs: Inputs, cfg: RunConfig, hooks: Hooks, fmt: (t: number) => string): Promise<{ result: BenchResult; shots: CompareShot[] }> => {
  const rows: RunRecord[] = [];
  for (const variant of cfg.variants) {
    for (const region of cfg.regions) {
      const label = `${regionLabel(region, fmt)} · ${variant.id}`;
      const runs = [];
      for (let k = 0; k < cfg.repeat && !hooks.signal.aborted; k++) runs.push({ stats: await playRegion(stage, region, variant, cfg.repeat > 1 ? `${label} #${k + 1}` : label, hooks) });
      if (!runs.length) break;
      rows.push({ region: { start: region.start, end: region.end }, variant: variant.id, runs: runs.length, stats: medianRun(runs).stats, fpsAll: runs.map((r) => r.stats.fps) });
    }
  }
  const shots: CompareShot[] = [];
  let skipped: string | undefined;
  if (cfg.compareFrames > 0 && !hooks.signal.aborted) {
    if (!hooks.grabber) skipped = hooks.grabberError ?? 'no pixel source';
    else {
      let lib: Libass | null = null;
      try {
        lib = await Libass.open(inputs.text, inputs.fonts);
        await stage.rebuild(cfg.variants[0]!);
        stage.setBlank(true);
        for (const region of cfg.regions) {
          const times = sampleTimes(region, cfg.compareFrames, stage.fps);
          for (let i = 0; i < times.length && !hooks.signal.aborted; i++) {
            const t = times[i]!;
            hooks.progress({ k: 'cmp', label: regionLabel(region, fmt), i: i + 1, n: times.length });
            stage.pause();
            await stage.seek(t);
            await settle(stage);
            const par = overBlack(await hooks.grabber.grab(stage.box));
            const ref = overBlack(await lib.frame(t, par.width, par.height));
            const d = diffFrames(par, ref);
            shots.push({ region: { start: region.start, end: region.end }, t, mean: d.mean, over8: d.over8, par, lib: ref, diff: d.image });
          }
        }
      } catch (e) {
        skipped = e instanceof Error ? e.message : String(e);
      } finally {
        stage.setBlank(false);
        await lib?.close();
      }
    }
  }
  const result: BenchResult = {
    schema: SCHEMA, par: VERSION, at: new Date().toISOString(), env: collectEnv(),
    input: { sha: inputs.sha, events: inputs.events, durationS: Math.round(inputs.durationS * 100) / 100, layout: inputs.layout, video: inputs.video, virtual: inputs.video ? null : { ...stage.virtual }, fps: stage.fps, fonts: inputs.fonts.length, missingFonts: inputs.missingFonts },
    settings: { variants: cfg.variants.map((v) => v.id), repeat: cfg.repeat, compareFrames: cfg.compareFrames, leadS: LEAD_S },
    rows, libass: shots.map(({ region, t, mean, over8 }) => ({ region, t, mean, over8 })),
    ...(skipped ? { libassSkipped: skipped } : {}),
  };
  return { result, shots };
};
