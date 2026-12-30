/** Shaders of the WebGL2 composite (see `GlBatch`). All colours are premultiplied, as in a 2D canvas. */

/** One instance = one quad: `src` (x, y, w, h) where it reads, `dst` (x, y, w, h) where it writes, `sig` its sigma, `page` the atlas layer. */
export const BLUR_VS = `#version 300 es
layout(location=0) in vec2 q;
layout(location=1) in vec4 src;
layout(location=2) in vec4 dst;
layout(location=3) in vec2 sig;
uniform vec2 tsz;
out vec2 p;
out vec4 rv;
out vec2 s;
out float pagef;
out vec2 kf;
layout(location=4) in vec2 pg;
void main() {
  pagef = pg.x;
  kf = vec2(floor(pg.y / 4096.0), mod(pg.y, 4096.0));
  p = q * dst.zw;
  rv = src;
  s = sig;
  gl_Position = vec4((dst.xy + q * dst.zw) / tsz * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * One direction of an exact gaussian (radius ceil(3 sigma), weights exp(-d^2 / 2 sigma^2) normalised over the taps, the kernel a
 * canvas `blur()` approximates). `p` is the output texel inside the instance's slot. Along `dir` the output keeps every k-th texel
 * (`k`, 1 for a narrow blur): output texel i stands for source position (i + 0.5) k - 0.5, and every source texel within 3 sigma of it
 * is read with its own distance. Across `dir` the texel is the same one. The source is `src.xy` plus that, less the slot margin
 * (ceil(3 sigma) per axis, only in the first pass, `hoff` 1), and reads as transparent outside `src`, so a bitmap's tail spreads into
 * the slot's margin exactly as onto an empty stage.
 */
/** Most taps one blur pass reads per output texel (radius 3 sigma each side): a wider sigma is never handed to the batch. */
export const MAX_TAPS = 1024;

const blurFs = (sampler: string, fetch: string) => `#version 300 es
precision highp float;
precision highp int;
in vec2 p;
in vec4 rv;
in vec2 s;
in float pagef;
in vec2 kf;
uniform ${sampler} t;
uniform vec2 dir;
uniform int hoff;
out vec4 o;
const int MAX_TAPS = ${MAX_TAPS};
vec4 r;
int page;
ivec2 k;
vec4 at(ivec2 c) {
  if (c.x < 0 || c.y < 0 || c.x >= int(r.z) || c.y >= int(r.w)) return vec4(0.0);
  return ${fetch};
}
void main() {
  // Per-instance values travel as plain varyings (the same at every vertex) and are rounded back to their integers here: flat
  // varyings need a geometry shader in ANGLE on Direct3D 11, which it compiles at the first draw (18-23 ms, Edge trace 2026-12-30).
  r = floor(rv + 0.5);
  page = int(pagef + 0.5);
  k = ivec2(floor(kf + 0.5));
  ivec2 c = ivec2(floor(p)) - ivec2(ceil(3.0 * s)) * hoff;
  ivec2 d = ivec2(dir);
  float sg = dot(s, dir);
  int kd = d.x * k.x + d.y * k.y;
  int R = int(ceil(3.0 * sg));
  int i0 = d.x * c.x + d.y * c.y;
  int off = d.x * int(ceil(3.0 * s.x)) * hoff + d.y * int(ceil(3.0 * s.y)) * hoff;
  float at0 = (float(i0 + off) + 0.5) * float(kd) - 0.5 - float(off);
  ivec2 base = c - d * i0;
  if (R == 0) { o = at(base + d * int(floor(at0 + 0.5))); return; }
  vec4 acc = vec4(0.0);
  float ws = 0.0;
  float q = -1.0 / (2.0 * sg * sg);
  int lo = int(ceil(at0 - float(R))), hi = int(floor(at0 + float(R)));
  // A constant trip count with an early exit: Direct3D's shader compiler (ANGLE on Windows) handles it as a real loop, and a bad
  // bound can never spin the GPU.
  for (int t = 0; t < MAX_TAPS; t++) {
    int j = lo + t;
    if (j > hi) break;
    float dj = float(j) - at0;
    float w = exp(dj * dj * q);
    ws += w;
    acc += w * at(base + d * j);
  }
  o = acc / ws;
}`;

/** Horizontal pass: atlas (texture array layer) to the first scratch texture. */
export const BLUR_H_FS = blurFs('highp sampler2DArray', 'texelFetch(t, ivec3(ivec2(r.xy) + c, page), 0)');
/** Vertical pass: first scratch to second, same slot layout, so `src` is the slot itself and `hoff` is 0. */
export const BLUR_V_FS = blurFs('highp sampler2D', 'texelFetch(t, ivec2(r.xy) + c, 0)');

/** Composite: `src` (x, y, w, h) texels of the atlas layer (page >= 0) or of the blurred scratch (page < 0), placed by the 2x3 matrix `m`/`e`. */
export const COMP_VS = `#version 300 es
layout(location=0) in vec2 q;
layout(location=1) in vec4 src;
layout(location=2) in vec4 m;
layout(location=3) in vec4 e;
layout(location=4) in vec4 clip;
uniform vec2 vp;
out vec2 uv;
out vec2 dp;
out float a;
out float pg;
out vec4 cr;
void main() {
  vec2 l = q * src.zw;
  vec2 d = vec2(m.x * l.x + m.z * l.y + e.x, m.y * l.x + m.w * l.y + e.y);
  dp = d;
  cr = clip;
  uv = src.xy + l;
  a = e.z;
  pg = e.w;
  gl_Position = vec4(d.x / vp.x * 2.0 - 1.0, 1.0 - d.y / vp.y * 2.0, 0.0, 1.0);
}`;

export const COMP_FS = `#version 300 es
precision highp float;
in vec2 uv;
in vec2 dp;
in float a;
in float pg;
in vec4 cr;
uniform highp sampler2DArray atlas;
uniform sampler2D blurred;
uniform vec2 asz;
uniform vec2 bsz;
out vec4 o;
void main() {
  if (dp.x < cr.x || dp.y < cr.y || dp.x >= cr.z || dp.y >= cr.w) discard;
  float page = floor(pg + 0.5);
  o = (page >= 0.0 ? texture(atlas, vec3(uv / asz, page)) : texture(blurred, uv / bsz)) * a;
}`;
