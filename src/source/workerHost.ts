import { coalesceStripLines, stripClipQuad } from '../core/coalesce';
import { msOf } from '../core/time';
import { XparError } from '../format/errors';
import { eventToWire, type WireAssEvent } from '../parser/EventParser';
import { prepareWindowLines } from '../anim/prepareStrips';
import { openSource } from './open';
import type { FromWorker, ToWorker } from './protocol';
import type { SubtitleSource } from './types';

/** The part of a worker global scope the host needs (also satisfied by a test double). */
export interface HostScope {
  postMessage(m: FromWorker): void;
  addEventListener(type: 'message', fn: (e: { data: ToWorker }) => void): void;
}

/**
 * Serves one `SubtitleSource` over messages: open (with progress), read windows (cancellable), warm, font section.
 * Runs inside the Worker built from `worker.ts`; takes any scope so it can be tested without a real Worker.
 */
export const attachSourceHost = (scope: HostScope): void => {
  let source: SubtitleSource | null = null;
  const aborts = new Map<number, AbortController>();
  const fail = (id: number, e: unknown): void => {
    scope.postMessage({ op: 'error', id, message: e instanceof Error ? e.message : String(e), code: e instanceof XparError ? e.code : undefined });
  };
  const stats = () => source?.stats?.() ?? { bytesRead: 0, decodeMs: 0 };
  scope.addEventListener('message', ({ data: m }) => {
    if (m.op === 'open') {
      const ac = new AbortController();
      aborts.set(m.id, ac);
      openSource(m.blob, { kind: m.kind, signal: ac.signal, onProgress: (bytes, total) => scope.postMessage({ op: 'progress', id: m.id, bytes, total }) })
        .then((s) => {
          source = s;
          scope.postMessage({ op: 'opened', id: m.id, kind: s.kind, script: s.script, duration: s.duration, eventCount: s.eventCount, stats: stats() });
        }, (e) => fail(m.id, e))
        .finally(() => aborts.delete(m.id));
    } else if (m.op === 'read' && source) {
      const ac = new AbortController();
      aborts.set(m.id, ac);
      const opts = { skipLazy: true, dedupeOpaqueDrawings: true, ...(m.minStartMs !== undefined ? { minStartMs: m.minStartMs } : {}) };
      source.readWindow(m.t0, m.t1, ac.signal, opts).then((events) => {
        if (ac.signal.aborted) return;
        const out = m.minStartMs === undefined ? events : events.filter((e) => msOf(e.start) >= m.minStartMs!);
        let wire: WireAssEvent[];
        // Coalescing only pays off for dense frame-by-frame drawing windows; an ordinary window stays a raw wire copy.
        let denseStrips = false;
        if (m.coalesce && out.length >= 64) {
          for (let i = 0; i < out.length; i++) {
            const t = out[i].text;
            if (t.includes('\\clip') && t.includes('\\p')) { denseStrips = true; break; }
          }
        }
        if (m.coalesce && denseStrips) {
          // Do the expensive tag parsing + strip coalescing on the worker thread; only the merged DOM lines cross back.
          const styles = source!.script.styles;
          const info = source!.script.info;
          const prepared = prepareWindowLines(out, styles, info);
          const merged = coalesceStripLines(prepared, styles);
          wire = merged.map((l) => {
            const w = eventToWire(l.event);
            if (l.event.id.startsWith('coalesced:')) {
              const clip = l.event.lineTags.clip;
              const vclip = l.event.lineTags.vclip;
              // The synthetic line overrides the clip; its original clip tag in the text is dead weight on the wire.
              w.text = w.text.replace(/\\(?:i?clip)\([^)]*\)/g, '');
              if (clip?.rect) w.clip = clip.rect;
              else if (vclip?.quads) w.quads = Float32Array.from(vclip.quads);
              else if (vclip?.drawing) w.vclip = vclip.drawing;
            } else {
              // Single (unmerged) strips keep their original id; carry the exact quad so the strip canvas can draw them too.
              const quad = stripClipQuad(l);
              if (quad) w.quads = Float32Array.from(quad);
            }
            return w;
          });
        } else {
          wire = out.map(eventToWire);
        }
        // Large windows (thousands of coalesced lines) arrive as several small messages: one multi-megabyte structured
        // clone blocks the main thread for tens of milliseconds, while small chunks each cost a few.
        const CHUNK = 128;
        if (wire.length > CHUNK) {
          for (let i = 0; i < wire.length; i += CHUNK) {
            const events = wire.slice(i, i + CHUNK);
            if (i + CHUNK < wire.length) scope.postMessage({ op: 'windowChunk', id: m.id, events });
            else scope.postMessage({ op: 'window', id: m.id, events, stats: stats() });
          }
        } else {
          scope.postMessage({ op: 'window', id: m.id, events: wire, stats: stats() });
        }
      }, (e) => { if (!ac.signal.aborted) fail(m.id, e); }).finally(() => aborts.delete(m.id));
    } else if (m.op === 'warm' && source) void source.readWindow(m.t0, m.t1).catch(() => undefined);
    else if (m.op === 'fonts' && source) {
      (source.fontSection?.() ?? Promise.resolve(null)).then((text) => scope.postMessage({ op: 'fonts', id: m.id, text }), (e) => fail(m.id, e));
    } else if (m.op === 'cancel') aborts.get(m.id)?.abort();
    else if (m.op === 'close') { source?.close?.(); source = null; }
  });
};
