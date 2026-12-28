/** Shaders of the WebGL2 composite (see `GlBatch`). All colours are premultiplied, as in a 2D canvas. */

/** One instance = one quad: `src` (x, y, w, h) where it reads, `dst` (x, y, w, h) where it writes, `sig` its sigma, `page` the atlas layer. */
export const BLUR_VS = `#version 300 es
layout(location=0) in vec2 q;
layout(location=1) in vec4 src;
layout(location=2) in vec4 dst;
layout(location=3) in vec2 sig;
uniform vec2 tsz;
out vec2 p;
flat out vec4 r;
flat out vec2 s;
flat out int page;
layout(location=4) in float pg;
void main() {
  page = int(pg);
  p = q * dst.zw;
  r = src;
  s = sig;
  gl_Position = vec4((dst.xy + q * dst.zw) / tsz * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * One direction of an exact gaussian (radius ceil(3 sigma), weights exp(-i^2 / 2 sigma^2) normalised over the taps, the kernel a
 * canvas `blur()` approximates). `p` is the output texel inside the instance's slot; the source texel is `src.xy + p` less the
 * slot margin (ceil(3 sigma) per axis, only in the first pass, `hoff` 1) and
 * reads as transparent outside `src`, so a bitmap's tail spreads into the slot's margin exactly as onto an empty stage.
 */
const blurFs = (sampler: string, fetch: string) => `#version 300 es
precision highp float;
precision highp int;
in vec2 p;
flat in vec4 r;
flat in vec2 s;
flat in int page;
uniform ${sampler} t;
uniform vec2 dir;
uniform int hoff;
out vec4 o;
vec4 at(ivec2 c) {
  if (c.x < 0 || c.y < 0 || c.x >= int(r.z) || c.y >= int(r.w)) return vec4(0.0);
  return ${fetch};
}
void main() {
  ivec2 c = ivec2(floor(p)) - ivec2(ceil(3.0 * s)) * hoff;
  float sg = dot(s, dir);
  int R = int(ceil(3.0 * sg));
  if (R == 0) { o = at(c); return; }
  vec4 acc = vec4(0.0);
  float ws = 0.0;
  float k = -1.0 / (2.0 * sg * sg);
  for (int i = -R; i <= R; i++) {
    float w = exp(float(i * i) * k);
    ws += w;
    acc += w * at(c + ivec2(dir) * i);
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
uniform vec2 vp;
out vec2 uv;
flat out float a;
flat out float page;
void main() {
  vec2 l = q * src.zw;
  vec2 d = vec2(m.x * l.x + m.z * l.y + e.x, m.y * l.x + m.w * l.y + e.y);
  uv = src.xy + l;
  a = e.z;
  page = e.w;
  gl_Position = vec4(d.x / vp.x * 2.0 - 1.0, 1.0 - d.y / vp.y * 2.0, 0.0, 1.0);
}`;

export const COMP_FS = `#version 300 es
precision highp float;
in vec2 uv;
flat in float a;
flat in float page;
uniform highp sampler2DArray atlas;
uniform sampler2D blurred;
uniform vec2 asz;
uniform vec2 bsz;
out vec4 o;
void main() {
  o = (page >= 0.0 ? texture(atlas, vec3(uv / asz, page)) : texture(blurred, uv / bsz)) * a;
}`;
