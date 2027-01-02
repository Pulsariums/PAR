/** Compact per-Dialogue-line index of a dense run (built when the run has many event lines). */
export interface AssMicro {
  /** Dialogue rows in this run. */
  n: number;
  /** Row byte offset relative to the run's `off`. */
  off: Uint32Array;
  /** Row raw byte length including its line terminator (0 at EOF without one). */
  len: Uint32Array;
  startMs: Float64Array;
  endMs: Float64Array;
  /** File-order Dialogue ordinal (`ev.index`). */
  ord: Uint32Array;
  /** Event format id of the row (`AssRange.fmt`). */
  fmt: Int32Array;
  /** Content hash of the raw row text, used to group identical track rows without hashing long strings per read. */
  hash?: Uint32Array;
}

/** A run of consecutive event lines in the original file. */
export interface AssRange {
  off: number;
  len: number;
  minStartMs: number;
  maxEndMs: number;
  /** Dialogue ordinal of the first Dialogue line of the run. */
  ord0: number;
  fmt: number;
  count: number;
}

export interface AssIndexOptions {
  /** Close a run after this many bytes (default 256 KiB). */
  rangeBytes?: number;
  /** Events at least this long (ms) get runs of their own so they do not widen the short runs (default 20 s). */
  longMs?: number;
  maxHeaderBytes?: number;
  /** Memory cap for compact per-line indexes of runs (default: a share of the file size, capped at 32 MB). */
  microBudgetBytes?: number;
  /** Bytes consumed so far, and the file size (after each slice). */
  onProgress?: (bytesRead: number, total: number) => void;
  /** Rejects with XparError('ABORTED'). */
  signal?: AbortSignal;
}

export interface AssIndexData {
  ranges: AssRange[];
  /** Parallel to `ranges`: compact line index for dense runs, undefined for sparse ones. */
  micro?: Array<AssMicro | undefined>;
  header: string;
  formats: string[];
  durationMs: number;
  events: number;
  bytes: number;
  /** Byte range of the `[Fonts]` section, or null. */
  fonts: { off: number; len: number } | null;
}
