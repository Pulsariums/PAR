import { isStandardV4pFormat, parseDialogue, parseDialogueStandardLine, V4_EVENT_FORMAT, V4P_EVENT_FORMAT } from '../parser/EventParser';
import { isDrawingOnlyText } from '../parser/drawingText';
import { findStyle } from '../parser/StyleParser';
import { parseScript } from '../parser/ScriptParser';
import { splitKeyValue } from '../parser/sections';
import type { AssEvent, ParsedScript } from '../types/script';

import { ByteLru } from '../util/ByteLru';
import { throwIfAborted } from '../util/cancel';

import { fail } from './errors';
import type { AssIndexData, AssIndexOptions, AssMicro, AssRange } from './assTypes';
import { LineSplitter } from './lines';
import { LineScanner } from './scan';

const KEPT = new Set(['script info', 'v4+ styles', 'v4 styles', 'v4 styles+', 'events']);
const DEC = new TextDecoder('utf-8');
let rowScratch = new Uint8Array(64 * 1024);

/** Yields to worker message tasks (so a cancel/seek message can run) without timer clamping. */
const yieldWaiters: Array<() => void> = [];
let yieldPort: MessageChannel | null = null;
let yieldScheduled = false;
const nextTask = (): Promise<void> => {
  if (typeof MessageChannel === 'undefined') return new Promise((resolve) => { setTimeout(resolve, 0); });
  if (!yieldPort) {
    yieldPort = new MessageChannel();
    yieldPort.port1.onmessage = () => {
      yieldScheduled = false;
      const waiters = yieldWaiters.splice(0);
      for (let i = 0; i < waiters.length; i++) waiters[i]();
    };
  }
  return new Promise((resolve) => {
    yieldWaiters.push(resolve);
    if (!yieldScheduled) { yieldScheduled = true; yieldPort!.port2.postMessage(0); }
  });
};
const CACHED_BATCH_BYTES = 256 * 1024;
/** Bytes a micro row costs (Uint32 offset/len/ord, Float64 start/end, Int32 fmt). */
const MICRO_ROW_BYTES = 4 + 4 + 8 + 8 + 4 + 4 + 4;
/** Default micro memory cap: a quarter of the file, clamped to [1 MB, 32 MB]. Runs beyond it fall back to whole-run reads. */

export type { AssIndexData, AssIndexOptions, AssRange, AssMicro } from './assTypes';

interface RowAcc {
  offs: number[];
  lens: number[];
  starts: number[];
  ends: number[];
  ords: number[];
  fmts: number[];
  hashes: number[];
}

const rowHash = (text: string): number => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
};

/** Plain-ASS time index. Holds offsets only; the text stays in the file and is fetched with Blob.slice (or HTTP Range). */
export class AssIndex {
  readonly script: ParsedScript;
  private readonly cache = new ByteLru<number, string[]>(64 << 20);
  /** Parsed dialogue of a run: a seek that touches the same runs again never re-parses their text. */
  private readonly events = new ByteLru<number, Array<{ ev: AssEvent; line: string }>>(64 << 20);
  /**
   * Raw bytes of runs whose selected rows are scattered (interleaved tracks). Reading a few spans per row from a Blob
   * turns one 0.1 s window into thousands of async slices; keeping the run once makes later windows memory reads only.
   */
  private readonly runBytes: ByteLru<number, Uint8Array>;
  /** Minimum non-adjacent spans among selected rows before the whole run is cached instead of sliced per span. */
  private static readonly CACHE_SPAN_MIN = 6;
  private static readonly PREFETCH_GROUP_BYTES = 32 << 20;
  /** `Format:` folder list and whether it is the standard V4+ layout (fast parser path). */
  private readonly formatCache = new Map<number, { fields: string[]; standard: boolean }>();

  constructor(readonly data: AssIndexData, private readonly blob: Blob) {
    this.script = parseScript(data.header);
    const cap = Math.min(160 << 20, Math.max(24 << 20, Math.floor(blob.size * 0.75)));
    this.runBytes = new ByteLru<number, Uint8Array>(cap);
  }

  get duration(): number {
    return this.data.durationMs / 1000;
  }

  get ranges(): readonly AssRange[] {
    return this.data.ranges;
  }

  private formatInfo(fmt: number): { fields: string[]; standard: boolean } {
    let info = this.formatCache.get(fmt);
    if (!info) {
      const fields = this.fields(fmt);
      info = { fields, standard: isStandardV4pFormat(fields) };
      this.formatCache.set(fmt, info);
    }
    return info;
  }

  private fields(fmt: number): string[] {
    if (fmt >= 0) return this.data.formats[fmt].split(',');
    return /^v4\.00$/i.test(this.script.info.scriptType.trim()) ? V4_EVENT_FORMAT : V4P_EVENT_FORMAT;
  }

  private async lines(i: number): Promise<string[]> {
    let l = this.cache.get(i);
    if (!l) {
      const r = this.data.ranges[i];
      const text = DEC.decode(await this.blob.slice(r.off, r.off + r.len).arrayBuffer());
      l = text.split('\n').map((s) => (s.endsWith('\r') ? s.slice(0, -1) : s));
      if (l[l.length - 1] === '') l.pop();
      this.cache.set(i, l, r.len * 2);
    }
    return l;
  }

  /** The parsed dialogue of a run (with file-order ordinals); built once, so re-reads only filter by time. */
  private async dialogues(i: number): Promise<Array<{ ev: AssEvent; line: string }>> {
    let d = this.events.get(i);
    if (!d) {
      const r = this.data.ranges[i];
      const fields = this.fields(r.fmt);
      let ord = r.ord0;
      d = [];
      for (const line of await this.lines(i)) {
        const kv = splitKeyValue(line.replace(/^\s+/, ''));
        if (!kv || kv[0].toLowerCase() !== 'dialogue') continue;
        const ev = parseDialogue(fields, kv[1], ord++);
        if (typeof ev !== 'string') d.push({ ev, line });
      }
      this.events.set(i, d, r.len * 4);
    }
    return d;
  }

  /** Raw text of run `i` (event lines only); lets callers sample the file without reading all of it. */
  async rangeText(i: number): Promise<string> {
    return (await this.lines(i)).join('\n') + '\n';
  }

  get header(): string {
    return this.data.header;
  }

  /** Raw Dialogue lines visible in [t0, t1) (file order) with their ordinals; no parsing of the text. */
  async readWindowLines(t0: number, t1: number, minStartMs?: number): Promise<Array<{ ordinal: number; line: string }>> {
    const out: Array<{ ordinal: number; line: string }> = [];
    for (const ev of await this.window(t0, t1, undefined, minStartMs)) out.push({ ordinal: ev.ev.index, line: ev.line });
    return out;
  }

  /** Mini ASS document (header + the window's events). */
  async readWindowText(t0: number, t1: number, minStartMs?: number): Promise<string> {
    return `${this.data.header}\n${(await this.readWindowLines(t0, t1, minStartMs)).map((l) => l.line).join('\n')}\n`;
  }

  /** Events visible in [t0, t1): same structures and ids as parsing the whole file. */
  async readWindow(t0: number, t1: number, signal?: AbortSignal, minStartMs?: number, skipLazy = false, dedupeOpaqueDrawings = false): Promise<AssEvent[]> {
    return (await this.window(t0, t1, signal, minStartMs, skipLazy, dedupeOpaqueDrawings)).map((w) => w.ev);
  }

  /** Number of non-adjacent byte spans the selected rows occupy inside a run. */
  private spanCount(m: AssMicro, sel: number[]): number {
    let spans = 0;
    let end = -1;
    for (let q = 0; q < sel.length; q++) {
      const k = sel[q];
      const s = m.off[k];
      if (s !== end) { spans++; end = s + m.len[k]; }
      else end = s + m.len[k];
    }
    return spans;
  }

  /** Reads whole runs once in contiguous groups (a track-serialized scene is one contiguous byte range). */
  private async prefetchRuns(ids: readonly number[], signal: AbortSignal | undefined): Promise<void> {
    const todo = ids.filter((i) => !this.runBytes.has(i)).sort((a, b) => a - b);
    if (!todo.length) return;
    const ranges = this.data.ranges;
    let group: number[] = [];
    let groupOff = 0;
    let groupLen = 0;
    const maxGroup = Math.min(AssIndex.PREFETCH_GROUP_BYTES, this.runBytes.capBytes);
    const flush = async (): Promise<void> => {
      if (!group.length) return;
      throwIfAborted(signal);
      const ab = await this.blob.slice(groupOff, groupOff + groupLen).arrayBuffer();
      throwIfAborted(signal);
      const bytes = new Uint8Array(ab);
      let at = 0;
      for (let q = 0; q < group.length; q++) {
        const i = group[q];
        const r = ranges[i];
        this.runBytes.set(i, bytes.subarray(at, at + r.len), r.len);
        at += r.len;
      }
      group = [];
      groupLen = 0;
    };
    for (let q = 0; q < todo.length; q++) {
      const i = todo[q];
      const r = ranges[i];
      const rStart = r.off;
      if (group.length && (rStart !== groupOff + groupLen || groupLen + r.len > maxGroup)) await flush();
      if (!group.length) { groupOff = rStart; groupLen = 0; }
      group.push(i);
      groupLen += r.len;
    }
    await flush();
  }

  /**
   * Decodes all selected rows of every cached run of a window with one TextDecoder call (their bytes are copied, LF
   * separated, into a scratch buffer) and parses them. A track-serialized frame has hundreds of tiny selected rows in
   * hundreds of runs; one decoder call per run still dominated the window read.
   */
  private async microWindowCachedBatch(
    entries: Array<{ m: AssMicro; fields: string[]; standard: boolean; sel: number[]; bytes: Uint8Array }>,
    t0: number, t1: number, signal: AbortSignal | undefined, minStartMs: number | undefined,
    out: Array<{ ev: AssEvent; line: string }>, skipLazy: boolean, dedupeDrawings = false,
  ): Promise<void> {
    const cpy = (hit: AssEvent, ord: number): AssEvent => ({
      id: String(ord), index: ord, layer: hit.layer, start: hit.start, end: hit.end, style: hit.style,
      name: hit.name, marginL: hit.marginL, marginR: hit.marginR, marginV: hit.marginV,
      effect: hit.effect, text: hit.text,
    }) as AssEvent;
    let sliceStart = performance.now();
    if (!skipLazy) {
      // Lazy getters stay on every row when the caller did not ask to skip them: decode and parse each row.
      for (let e = 0; e < entries.length; e++) {
        const { m, fields, standard, sel, bytes } = entries[e];
        for (let q = 0; q < sel.length; q++) {
          if ((q & 63) === 0) throwIfAborted(signal);
          const k = sel[q];
          const off = m.off[k];
          let end = off + m.len[k];
          if (end > off && bytes[end - 1] === 10) end--;
          if (end > off && bytes[end - 1] === 13) end--;
          const line = DEC.decode(bytes.subarray(off, end));
          let ev: AssEvent | string;
          if (standard) {
            ev = parseDialogueStandardLine(line, m.ord[k], true);
            if (typeof ev === 'string') {
              const kv = splitKeyValue(line.replace(/^\s+/, ''));
              if (!kv || kv[0].toLowerCase() !== 'dialogue') continue;
              ev = parseDialogue(fields, kv[1], m.ord[k]);
              if (typeof ev === 'string') continue;
            }
          } else {
            const kv = splitKeyValue(line.replace(/^\s+/, ''));
            if (!kv || kv[0].toLowerCase() !== 'dialogue') continue;
            ev = parseDialogue(fields, kv[1], m.ord[k]);
            if (typeof ev === 'string') continue;
          }
          if (!(ev.start < t1 && ev.end > t0)) continue;
          if (minStartMs !== undefined && Math.round(ev.start * 1000) < minStartMs) continue;
          out.push({ ev, line });
        }
        if (performance.now() - sliceStart >= 4) {
          await nextTask();
          throwIfAborted(signal);
          sliceStart = performance.now();
        } else throwIfAborted(signal);
      }
      return;
    }
    interface CanonRow {
      bytes: Uint8Array; off: number; rowLen: number;
      standard: boolean; fmt: number; fields: string[];
      firstOrd: number;
      line?: string; ev?: AssEvent; eligible: boolean;
      rec?: { slot: number; ord: number; hit: AssEvent; line: string };
    }
    const sameRow = (a: Uint8Array, ao: number, b: Uint8Array, bo: number, n: number): boolean => {
      for (let i = 0; i < n; i++) if (a[ao + i] !== b[bo + i]) return false;
      return true;
    };
    const dedupe = dedupeDrawings;
    const canonBuckets = new Map<number, CanonRow[]>();
    const eligibleRecs: Array<{ slot: number; ord: number; hit: AssEvent; line: string }> = [];
    const slots: Array<{ ev: AssEvent; line: string } | undefined> = [];
    const opaqueDrawing = (ev: AssEvent): boolean => {
      const style = findStyle(this.script.styles, ev.style);
      if (style.primaryAlpha !== 0 || style.outline !== 0 || style.shadow !== 0 || style.borderStyle !== 1) return false;
      const text = ev.text;
      if (!text.includes('\\p') || text.includes('\\t')) return false;
      if (/\\[1-4]a|\\alpha|\\fad|\\bord|\\shad|\\blur|\\be|\\pbo|\\r/i.test(text)) return false;
      return isDrawingOnlyText(text);
    };
    let e0 = 0;
    while (e0 < entries.length) {
      let e1 = e0;
      let pos = 0;
      const canonRows: CanonRow[] = [];
      const rowOrds: number[] = [];
      const rowCanons: CanonRow[] = [];
      while (e1 < entries.length) {
        const { m, fields, standard, sel, bytes } = entries[e1];
        const fmts = m.fmt;
        const hashes = m.hash;
        for (let q = 0; q < sel.length; q++) {
          const k = sel[q];
          const off = m.off[k];
          let end = off + m.len[k];
          if (end > off && bytes[end - 1] === 10) end--;
          if (end > off && bytes[end - 1] === 13) end--;
          const rowLen = end - off;
          const ord = m.ord[k];
          const fmt = fmts ? fmts[k] : -1;
          const hash = hashes ? hashes[k] : 0;
          let bucket = canonBuckets.get(hash);
          let canon: CanonRow | undefined;
          if (bucket) {
            for (let b = 0; b < bucket.length; b++) {
              const c = bucket[b];
              if (c.rowLen === rowLen && c.standard === standard && c.fmt === fmt && sameRow(c.bytes, c.off, bytes, off, rowLen)) { canon = c; break; }
            }
          }
          if (!canon) {
            canon = { bytes, off, rowLen, standard, fmt, fields, firstOrd: ord, eligible: false };
            if (pos + rowLen + 1 > rowScratch.length) {
              let cap = rowScratch.length * 2;
              while (cap < pos + rowLen + 1) cap *= 2;
              const nb = new Uint8Array(cap);
              nb.set(rowScratch.subarray(0, pos));
              rowScratch = nb;
            }
            rowScratch.set(bytes.subarray(off, end), pos);
            pos += rowLen;
            rowScratch[pos++] = 10;
            if (!bucket) canonBuckets.set(hash, bucket = []);
            bucket.push(canon);
            canonRows.push(canon);
          }
          rowOrds.push(ord);
          rowCanons.push(canon);
        }
        e1++;
        if (pos >= CACHED_BATCH_BYTES) break;
      }
      const lines = DEC.decode(rowScratch.subarray(0, pos)).split('\n');
      for (let ci = 0; ci < canonRows.length; ci++) {
        if ((ci & 255) === 0) throwIfAborted(signal);
        const c = canonRows[ci];
        const line = lines[ci];
        if (line === undefined) continue;
        c.line = line;
        let ev: AssEvent | string;
        if (c.standard) {
          ev = parseDialogueStandardLine(line, c.firstOrd, false);
          if (typeof ev === 'string') {
            const kv = splitKeyValue(line.replace(/^\s+/, ''));
            if (!kv || kv[0].toLowerCase() !== 'dialogue') continue;
            ev = parseDialogue(c.fields, kv[1], c.firstOrd);
            if (typeof ev === 'string') continue;
          }
        } else {
          const kv = splitKeyValue(line.replace(/^\s+/, ''));
          if (!kv || kv[0].toLowerCase() !== 'dialogue') continue;
          ev = parseDialogue(c.fields, kv[1], c.firstOrd);
          if (typeof ev === 'string') continue;
        }
        c.ev = ev;
        if (dedupe) c.eligible = opaqueDrawing(ev);
      }
      for (let ri = 0; ri < rowOrds.length; ri++) {
        if ((ri & 255) === 0) throwIfAborted(signal);
        const canon = rowCanons[ri];
        const ev = canon.ev;
        if (!ev) continue;
        const ord = rowOrds[ri];
        if (dedupe && canon.eligible) {
          if (!canon.rec) {
            canon.rec = { slot: slots.length, ord, hit: ev, line: canon.line! };
            eligibleRecs.push(canon.rec);
          } else {
            canon.rec.slot = slots.length;
            canon.rec.ord = ord;
          }
          slots.push(undefined);
          continue;
        }
        const keep = ev.start < t1 && ev.end > t0 && (minStartMs === undefined || Math.round(ev.start * 1000) >= minStartMs);
        if (!keep) { if (dedupe) slots.push(undefined); continue; }
        const outEv = ord === canon.firstOrd ? ev : cpy(ev, ord);
        if (dedupe) slots.push({ ev: outEv, line: canon.line! });
        else out.push({ ev: outEv, line: canon.line! });
      }
      e0 = e1;
      if (performance.now() - sliceStart >= 4) {
        await nextTask();
        throwIfAborted(signal);
        sliceStart = performance.now();
      } else throwIfAborted(signal);
    }
    if (dedupe) {
      for (let q = 0; q < eligibleRecs.length; q++) {
        const rec = eligibleRecs[q];
        const h = rec.hit;
        if (!(h.start < t1 && h.end > t0)) continue;
        if (minStartMs !== undefined && Math.round(h.start * 1000) < minStartMs) continue;
        slots[rec.slot] = { ev: cpy(h, rec.ord), line: rec.line };
      }
      for (let i = 0; i < slots.length; i++) { const s = slots[i]; if (s) out.push(s); }
    }
  }

  /** Decodes only the selected rows of a dense run, merging adjacent byte spans into one slice. */
  private async microWindow(
    r: AssRange, m: AssMicro, fields: string[], sel: number[],
    t0: number, t1: number, signal: AbortSignal | undefined, minStartMs: number | undefined,
    out: Array<{ ev: AssEvent; line: string }>,
  ): Promise<void> {
    const base = r.off;
    let rows: number[] = [sel[0]];
    let startAbs = base + m.off[sel[0]];
    let endAbs = startAbs + m.len[sel[0]];
    let span = 0;
    for (let idx = 1; idx <= sel.length; idx++) {
      if (idx < sel.length) {
        const k = sel[idx];
        const kStart = base + m.off[k];
        if (kStart === endAbs) {
          endAbs = kStart + m.len[k];
          rows.push(k);
          continue;
        }
      }
      if ((span & 31) === 0) throwIfAborted(signal);
      const buf = await this.blob.slice(startAbs, endAbs).arrayBuffer();
      throwIfAborted(signal);
      const lines = DEC.decode(buf).split('\n');
      if (lines.length > rows.length && lines[lines.length - 1] === '') lines.pop();
      for (let q = 0; q < rows.length; q++) {
        if ((q & 63) === 63) throwIfAborted(signal);
        const k = rows[q];
        let line = lines[q];
        if (line === undefined) continue;
        if (line.endsWith('\r')) line = line.slice(0, -1);
        const kv = splitKeyValue(line.replace(/^\s+/, ''));
        if (!kv || kv[0].toLowerCase() !== 'dialogue') continue;
        const ev = parseDialogue(fields, kv[1], m.ord[k]);
        if (typeof ev === 'string') continue;
        if (!(ev.start < t1 && ev.end > t0)) continue;
        if (minStartMs !== undefined && Math.round(ev.start * 1000) < minStartMs) continue;
        out.push({ ev, line });
      }
      span++;
      if (idx < sel.length) {
        const k = sel[idx];
        rows = [k];
        startAbs = base + m.off[k];
        endAbs = startAbs + m.len[k];
      }
    }
  }

  private async window(t0: number, t1: number, signal?: AbortSignal, minStartMs?: number, skipLazy = false, dedupeDrawings = false): Promise<Array<{ ev: AssEvent; line: string }>> {
    const out: Array<{ ev: AssEvent; line: string }> = [];
    const a = t0 * 1000 - 1;
    const b = t1 * 1000 + 1;
    const ranges = this.data.ranges;
    const micros = this.data.micro;
    const work: Array<{ i: number; r: AssRange; m: AssMicro; fields: string[]; standard: boolean; sel: number[]; cache: boolean }> = [];
    const whole: number[] = [];
    let scanStart = performance.now();
    for (let i = 0; i < ranges.length; i++) {
      const r = ranges[i];
      if (!(r.minStartMs < b && r.maxEndMs > a)) continue;
      if ((i & 15) === 0 && performance.now() - scanStart >= 4) {
        await nextTask();
        throwIfAborted(signal);
        scanStart = performance.now();
      } else throwIfAborted(signal);
      const m = micros?.[i];
      if (m) {
        const sel: number[] = [];
        for (let k = 0; k < m.n; k++) {
          if (!(m.startMs[k] < b && m.endMs[k] > a)) continue;
          if (minStartMs !== undefined && m.startMs[k] < minStartMs) continue;
          sel.push(k);
        }
        if (sel.length) {
          const cache = this.runBytes.has(i) || this.spanCount(m, sel) >= AssIndex.CACHE_SPAN_MIN;
          const info = this.formatInfo(r.fmt);
          work.push({ i, r, m, fields: info.fields, standard: info.standard, sel, cache });
        }
      } else whole.push(i);
    }
    const fetchIds: number[] = [];
    for (let q = 0; q < work.length; q++) if (work[q].cache) fetchIds.push(work[q].i);
    if (fetchIds.length) await this.prefetchRuns(fetchIds, signal);
    // Process cached runs first (they are already in memory), then span/whole-run fallbacks.
    const cachedEntries: Array<{ m: AssMicro; fields: string[]; standard: boolean; sel: number[]; bytes: Uint8Array }> = [];
    const fallback: typeof work = [];
    for (let q = 0; q < work.length; q++) {
      const w = work[q];
      if (!w.cache) { fallback.push(w); continue; }
      const bytes = this.runBytes.get(w.i);
      if (bytes) cachedEntries.push({ m: w.m, fields: w.fields, standard: w.standard, sel: w.sel, bytes });
      else fallback.push(w);
    }
    if (cachedEntries.length) await this.microWindowCachedBatch(cachedEntries, t0, t1, signal, minStartMs, out, skipLazy, dedupeDrawings);
    for (let q = 0; q < fallback.length; q++) {
      const w = fallback[q];
      await this.microWindow(w.r, w.m, w.fields, w.sel, t0, t1, signal, minStartMs, out);
    }
    for (let q = 0; q < whole.length; q++) {
      const i = whole[q];
      for (const w of await this.dialogues(i)) {
        if (w.ev.start < t1 && w.ev.end > t0 && (minStartMs === undefined || Math.round(w.ev.start * 1000) >= minStartMs)) out.push(w);
      }
    }
    // Cached runs are visited in file order and their micro rows ascend by ordinal, so the common all-cached window is
    // already in index order; only mixed/fallback reads need the sort.
    return fallback.length === 0 && whole.length === 0 ? out : out.sort((x, y) => x.ev.index - y.ev.index);
  }
}

/**
 * Streams the file ONCE (Blob.stream()), keeping only the index. Event lines are grouped into byte runs; run
 * metadata records the min start / max end, so unsorted files stay correct (they just touch more runs).
 */
export const indexAss = async (file: Blob, opts: AssIndexOptions = {}): Promise<AssIndex> => {
  const rangeBytes = opts.rangeBytes ?? 256 * 1024;
  const longMs = opts.longMs ?? 20_000;
  const maxHeader = opts.maxHeaderBytes ?? 8 * 1024 * 1024;
  const microBudget = opts.microBudgetBytes ?? Math.min(32 << 20, Math.max(1 << 20, Math.floor(file.size / 4)));
  const sc = new LineScanner();
  const sp = new LineSplitter();
  const data: AssIndexData = { ranges: [], micro: [], header: '', formats: [], durationMs: 0, events: 0, bytes: file.size, fonts: null };
  const header: string[] = [];
  let headerBytes = 0;
  let keep = false;
  let fontsEnd = false;
  let done2 = 0;
  let off = 0;
  let microBytes = 0;
  let cur: (AssRange & { long: boolean }) | null = null;
  let rows: RowAcc | null = null;
  const close = (): void => {
    if (cur) {
      const r: AssRange = { off: cur.off, len: cur.len, minStartMs: cur.minStartMs, maxEndMs: cur.maxEndMs, ord0: cur.ord0, fmt: cur.fmt, count: cur.count };
      data.ranges.push(r);
      let m: AssMicro | undefined;
      const n = rows ? rows.offs.length : 0;
      // A line index only pays off when it is smaller than the raw run it indexes and can still select among rows.
      if (rows && n > 1 && n * MICRO_ROW_BYTES < r.len && r.len <= 0xffffffff && microBytes + n * MICRO_ROW_BYTES <= microBudget) {
        const offs = new Uint32Array(n);
        const lens = new Uint32Array(n);
        const startMs = new Float64Array(n);
        const endMs = new Float64Array(n);
        const ord = new Uint32Array(n);
        const fmt = new Int32Array(n);
        const hash = new Uint32Array(n);
        for (let i = 0; i < n; i++) {
          offs[i] = rows.offs[i];
          lens[i] = rows.lens[i];
          startMs[i] = rows.starts[i];
          endMs[i] = rows.ends[i];
          ord[i] = rows.ords[i];
          fmt[i] = rows.fmts[i];
          hash[i] = rows.hashes[i];
        }
        m = { n, off: offs, len: lens, startMs, endMs, ord, fmt, hash };
        microBytes += n * MICRO_ROW_BYTES;
      }
      data.micro!.push(m);
    }
    cur = null;
    rows = null;
  };
  const onLine = (bytes: Uint8Array, eol: 0 | 1 | 2): void => {
    const size = bytes.length + eol;
    const text = DEC.decode(bytes);
    const before = sc.ordinal;
    const c = sc.scan(text);
    if (c.t === 'event') {
      data.events++;
      const long = c.endMs - c.startMs >= longMs;
      if (cur && (cur.fmt !== c.fmt || cur.long !== long || cur.len >= rangeBytes || (cur.off + cur.len !== off))) close();
      if (!cur) {
        cur = { off, len: 0, minStartMs: Infinity, maxEndMs: -Infinity, ord0: c.comment ? before : c.ordinal, fmt: c.fmt, count: 0, long };
        rows = { offs: [], lens: [], starts: [], ends: [], ords: [], fmts: [], hashes: [] };
      }
      cur.len += size;
      cur.count++;
      cur.minStartMs = Math.min(cur.minStartMs, c.startMs);
      cur.maxEndMs = Math.max(cur.maxEndMs, c.endMs);
      if (!c.comment && rows) {
        rows.offs.push(off - cur.off);
        rows.lens.push(size);
        rows.starts.push(c.startMs);
        rows.ends.push(c.endMs);
        rows.ords.push(c.ordinal);
        rows.fmts.push(c.fmt);
        rows.hashes.push(rowHash(text));
      }
      data.durationMs = Math.max(data.durationMs, c.endMs);
    } else {
      close();
      const h = /^\[(.+)\]$/.exec(text.trim());
      if (h) {
        keep = KEPT.has(h[1].trim().toLowerCase());
        if (h[1].trim().toLowerCase() === 'fonts') data.fonts = { off, len: 0 };
        else if (data.fonts && !fontsEnd) fontsEnd = true;
      }
      if (data.fonts && !fontsEnd) data.fonts.len = off + size - data.fonts.off;
      if (keep && headerBytes < maxHeader) {
        header.push(text);
        headerBytes += bytes.length + 1;
      }
    }
    off += size;
  };
  const reader = file.stream().getReader();
  let first = true;
  for (;;) {
    if (opts.signal?.aborted) {
      void reader.cancel();
      fail('ABORTED', 'indexing was cancelled');
    }
    const { done, value } = await reader.read();
    if (done) break;
    done2 += value.length;
    opts.onProgress?.(done2, file.size);
    let chunk = value;
    if (first && chunk.length >= 3 && chunk[0] === 0xef && chunk[1] === 0xbb && chunk[2] === 0xbf) {
      chunk = chunk.subarray(3);
      off = 3;
    }
    if (chunk.length) first = false;
    sp.push(chunk, onLine);
  }
  sp.end(onLine);
  close();
  data.header = header.join('\n');
  data.formats = sc.formats.map((f) => f.names.join(','));
  return new AssIndex(data, file);
};
