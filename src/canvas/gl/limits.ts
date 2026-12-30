/** Atlas page size and layers, blur scratch size, most instances per batch, floats per instance. */
export const ATLAS = 2048, LAYERS = 4, SCR_W = 4096, SCR_H = 2048, MAX = 4096, F = 16;

/** Sigma, in computed texels, of a downsampled blur: a gaussian this wide is read back bilinearly within 1/255 of the full one. */
export const DOWN = 3;
