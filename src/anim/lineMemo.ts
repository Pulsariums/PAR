/**
 * Per-line memo slots of the renderers, kept on the line itself.
 *
 * They were eight module-level WeakMaps keyed by `PreparedLine`. A WeakMap entry is an ephemeron, which the full collector marks in
 * extra fixpoint passes; with thousands of live lines in the Yomi no Tsugai 15 opening those passes took 20 to 30 ms of a 170 ms
 * full collection pause. A plain property is marked with the line, and goes with it just the same.
 */
export interface LineMemo {
  sig?: string;
  sigId?: { gen: number; id: number };
  envelope?: number;
  invariant?: unknown;
  reuse?: unknown;
  complexity?: { owner: object; value: unknown };
  strip?: unknown;
  /** Canvas wrap of the line (`SpriteSpec.wrap`), null when it cannot wrap. */
  wrap?: unknown;
  visualKey?: string;
  /** `firstStateInto`: the first fragment's state after its ops before the first `\\t` (time-independent). */
  prefix?: { styles: object; ops: readonly unknown[]; state: unknown; from: number };
}

export const lineMemo = (line: { memo?: LineMemo }): LineMemo => (line.memo ??= {});
