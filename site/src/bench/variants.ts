import type { PAROptions } from '../../../src/index';

/** The settings a run can be made with. `gl` is the renderer's own switch (globalThis.__PAR_GL), read when a renderer is created. */
export interface Variant { id: VariantId; options: Partial<PAROptions>; gl?: boolean }
export type VariantId = 'default' | 'gl-off' | 'dom' | 'canvas' | 'shed-off' | 'workers-off';

export const VARIANTS: readonly Variant[] = [
  { id: 'default', options: {} },
  { id: 'gl-off', options: {}, gl: false },
  { id: 'dom', options: { renderMode: 'dom' } },
  { id: 'canvas', options: { renderMode: 'canvas' } },
  { id: 'shed-off', options: { loadShedding: 'off' } },
  { id: 'workers-off', options: { workers: 'off' } },
];

export const variantById = (id: string): Variant | null => VARIANTS.find((v) => v.id === id) ?? null;
