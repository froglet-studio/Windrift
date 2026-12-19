/* Landfall renderer: one ray-marched scene. Global LFR. WebGL 2, no extension required.

   Every pixel walks one ray through the land's field f(p) (the same f as TL.DeepSet.field in land.js) and stops
   where it changes sign. Before the walk the ray is tested against up to 96 analytic spheres and capsules, so the
   walk can stop at the nearest one. What is hit is lit by a low sun and a sky fill, takes the land's shadow and the
   primitives' shadows, is covered by a water plane, painted with up to 32 ground decals, and fades into the sky
   with distance. A ray that hits nothing is sky. All of it lands in a buffer of canvas size times a scale factor,
   which is then stretched over the canvas, and additive point sprites are drawn over that.

   Coordinates are MAP coordinates everywhere: x east 0..1, y height, z north 0..1 (1 = the map's width = 100 m).
   Looking north (+z), east (+x) is on the right. A yaw of 0 faces +x and grows toward +z.

   Needs land.js (TL) loaded first. Loads in Node (the camera maths, LFR.figure and the shader text need no DOM);
   only LFR.Renderer touches a canvas. The API as built is written up in docs/render-api.md. */
(function (g) {
  'use strict';
  const TL = g.TL;
  if (!TL) throw new Error('render.js needs land.js (TL) loaded first');
  const N = TL.N;
  const MAX_PRIMS = 96,
    MAX_DECALS = 32,
    PRIM_FLOATS = 12,
    OBJ_W = 4,
    OBJ_H = MAX_PRIMS + MAX_DECALS,
    MAX_PARTICLES = 2048;
  /* The march's box. Outside the map the renderer draws scenery (the untouched land mirrored outward and sinking under
     the sea) for OUT map widths, and a flat bed beyond that; the simulation never goes there. */
  const OUT = 0.55,
    TOP = 0.56,
    STEPS = 200,
    WDEEP = 0.14;
  const DECAL = { RING: 0, DISC: 1, FILL: 2, BAND: 3, ARROW: 4, CHEVRON: 5 };

  const DVS = `#version 300 es
void main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

  /* ---- the scene ---- */
  const marchSource = (steps) => `#version 300 es
precision highp float; precision highp int;
uniform highp sampler2D u_ba; uniform highp sampler2D u_bb; uniform highp sampler2D u_atoms; uniform highp sampler2D u_tiles; uniform highp sampler2D u_wtab; uniform highp sampler2D u_obj;
uniform vec3 u_eye; uniform vec3 u_r; uniform vec3 u_u; uniform vec3 u_f; uniform vec2 u_res;
uniform float u_tanf; uniform float u_aspect; uniform float u_water; uniform float u_time; uniform float u_shadow; uniform float u_px;
uniform int u_nP; uniform int u_nD; uniform float u_debug;
/* the look */
uniform vec3 u_sun; uniform vec3 u_sunC; uniform vec3 u_ambC; uniform vec3 u_skyTop; uniform vec3 u_skyMid; uniform vec3 u_skyHor; uniform vec3 u_skyGlow; uniform vec3 u_fogC;
uniform vec3 u_l0; uniform vec3 u_l1; uniform vec3 u_l2; uniform vec3 u_l3; uniform vec3 u_l4;
uniform vec3 u_rock; uniform vec3 u_cutA; uniform vec3 u_cutB; uniform vec3 u_spoil; uniform vec3 u_bedC; uniform vec3 u_w0; uniform vec3 u_w1;
uniform vec4 u_fog;    /* density, start distance, cosine of the sun disc's radius, contour strength */
uniform vec4 u_tone;   /* exposure, haze mixed into the fog toward the sun, relief of the texture grain, spare */
out vec4 o;
const float K_IN = ${TL.K_IN};
const float BED = ${TL.BED};
const float OUT = ${OUT};
const vec3 BOXLO = vec3(-OUT, BED - 0.015, -OUT), BOXHI = vec3(1.0 + OUT, ${TOP}, 1.0 + OUT);

/* ---- the land's field: the same maths as TL.DeepSet.field in land.js, line for line ---- */
float baseH(vec2 xz, vec4 ga, vec2 gb){ vec2 uv = xz + 0.5 / ${N}.0; return dot(textureLod(u_ba, uv, 0.0), ga) + dot(textureLod(u_bb, uv, 0.0).rg, gb); }
float field(vec3 p){
  vec4 ga = vec4(1.0); vec2 gb = vec2(1.0); float add = 0.0; float y0 = p.y;
  p.xz = clamp(p.xz, 0.0, 1.0);
  ivec2 tc = clamp(ivec2(p.xz * ${TL.TS}.0), ivec2(0), ivec2(${TL.TS - 1}));
  int tile = tc.y * ${TL.TS} + tc.x;
  for (int s = 0; s < ${TL.DEEP_K}; s++) {
    float fi = texelFetch(u_tiles, ivec2(s, tile), 0).r;
    if (fi < 0.0) break;
    int i = int(fi);
    vec4 A = texelFetch(u_atoms, ivec2(0, i), 0), B = texelFetch(u_atoms, ivec2(1, i), 0);
    int ty = int(B.x);
    vec3 d = p - A.xyz;
    if (ty == 3) d.y = 0.0;
    float d2 = dot(d, d);
    if (d2 >= A.w) continue;
    vec4 C = texelFetch(u_atoms, ivec2(2, i), 0), D = texelFetch(u_atoms, ivec2(3, i), 0);
    int bi = int(B.y);
    float gband = bi < 4 ? ga[bi] : gb[bi - 4];
    float w = 1.0 - d2 / A.w;
    if (ty == 0) add += gband * (B.z * exp(-d2 * B.w) + C.x * exp(-d2 * C.y)) * smoothstep(0.0, ${TL.DOG_FADE}, w);
    else if (ty == 1) { float b = 1.0 + d2 * B.w; add -= gband * B.z * w * w / (b * sqrt(b)); }
    else if (ty == 2) { float t = clamp(dot(d, D.xyz), -C.z, C.z); vec3 q = d - D.xyz * t; q.y *= C.w; float q2 = dot(q, q); add += gband * (B.z * exp(-q2 * B.w) + C.x * exp(-q2 * C.y)) * w * w; }
    else if (ty == 3) { float fr = sqrt(d2) * B.w / ${TL.WV.D}; if (fr < ${TL.WV.NR - 1}.0) add -= B.z * textureLod(u_wtab, vec2((fr + 0.5) / ${TL.WV.NR}.0, (D.w / ${TL.WV.D} + 0.5) / ${TL.WV.NT}.0), 0.0).r; }
    else if (ty == 4) { vec4 E = texelFetch(u_atoms, ivec2(4, i), 0); float m = w * w; ga.yzw *= exp(m * E.xyz); gb *= exp(m * vec2(E.w, C.x)); }
    else if (ty == 5) { float a = -D.w * w * w, c = cos(a), sn = sin(a); p.xz = clamp(A.xz + vec2(d.x * c - d.z * sn, d.x * sn + d.z * c), 0.0, 1.0); }
    else { float re2 = d2 + C.y, re = sqrt(re2), e = sqrt(C.y), k1 = e * (0.5 / re + 0.5 * C.y / (re2 * re)), k2 = e * 0.5 / (re2 * re); p -= D.w * w * w * (k1 * D.xyz + k2 * dot(d, D.xyz) * d); p.xz = clamp(p.xz, 0.0, 1.0); p.y = max(p.y, ${TL.BED}); }
  }
  return min(max(p.y - baseH(p.xz, ga, gb), -K_IN) + add, y0 - (${TL.BED}));
}
/* What is drawn. Inside the map it IS field(). Outside, where the simulation's field only repeats the map's edge, it
   is scenery: the untouched land mirrored outward, lowered with distance until it is under any sea. */
float scene(vec3 p){
  vec2 q = clamp(p.xz, 0.0, 1.0), e = p.xz - q;
  float d = length(e);
  if (d <= 0.0) return field(p);
  float wild = p.y - baseH(1.0 - abs(1.0 - mod(p.xz, 2.0)), vec4(1.0), vec2(1.0));
  float f = d < 0.04 ? mix(field(vec3(q.x, p.y, q.y)), wild, d / 0.04) : wild;
  return min(f + 0.34 * smoothstep(0.0, 0.5, d), p.y - BED);
}
vec3 grad(vec3 p, float h){ vec2 e = vec2(h, -h); return normalize(e.xyy * scene(p + e.xyy) + e.yyx * scene(p + e.yyx) + e.yxy * scene(p + e.yxy) + e.xxx * scene(p + e.xxx) + vec3(0.0, 1e-7, 0.0)); }

float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y); }

/* ---- sky. hazeC is the colour at the horizon in a direction, and what distance fades to, so far land and far sea
   meet the sky without a line. ---- */
vec3 hazeC(vec3 rd){
  float k = 0.5 + 0.5 * dot(normalize(rd.xz + vec2(1e-6)), normalize(u_sun.xz + vec2(1e-6)));
  return mix(u_skyHor, u_skyGlow, k * k * k);
}
vec3 sunGlow(vec3 rd){ float s = max(dot(rd, u_sun), 0.0), s2 = s * s, s8 = s2 * s2 * s2 * s2; return u_sunC * (0.10 * s8 + 0.22 * s8 * s8 * s8 * s8); }
vec3 airC(vec3 rd){ return mix(u_fogC, hazeC(rd) + sunGlow(vec3(rd.x, max(rd.y, 0.0), rd.z)), u_tone.y); }
vec3 sky(vec3 rd, float disc){
  float y = max(rd.y, 0.0);
  vec3 c = mix(u_skyMid, u_skyTop, smoothstep(0.08, 0.75, y));
  c = mix(hazeC(rd), c, 1.0 - exp(-y * 5.5));
  /* a few thin bars of cloud low in the sky, lit from below by the sun */
  vec2 cp = rd.xz / (y + 0.22); cp = vec2(cp.x * 0.8 + cp.y * 0.6, cp.y * 0.8 - cp.x * 0.6);
  float cl = vnoise(cp * vec2(0.9, 5.5) + 3.1) * 0.65 + vnoise(cp * vec2(2.3, 13.0)) * 0.35;
  c = mix(c, mix(u_skyGlow, u_sunC, 0.35) * 0.9, smoothstep(0.52, 0.80, cl) * smoothstep(0.02, 0.09, y) * (1.0 - smoothstep(0.2, 0.5, y)) * 0.5);
  c += sunGlow(rd);
  float s = dot(rd, u_sun);
  c += disc * u_sunC * 1.6 * smoothstep(u_fog.z - 0.0004, u_fog.z + 0.0004, s);
  /* the first stars, high and away from the sun */
  vec2 sp = rd.xz / (0.35 + y) * 90.0; float st = hash(floor(sp));
  c += disc * step(0.992, st) * smoothstep(0.35, 0.8, y) * (1.0 - smoothstep(0.0, 0.25, length(fract(sp) - 0.5))) * 0.5 * (1.0 - s * s);
  /* the horizon is the fog's colour exactly */
  return mix(airC(rd), c, smoothstep(0.0, 0.035, y));
}

/* ---- primitives: spheres and capsules, solved exactly, with the ray's origin moved up close first so that small
   shapes far away do not lose their digits ---- */
float sphI(vec3 ro, vec3 rd, vec3 c, float r){ vec3 oc = ro - c; float b = dot(oc, rd), h = b * b - dot(oc, oc) + r * r; return h < 0.0 ? -1.0 : -b - sqrt(h); }
float capI(vec3 ro, vec3 rd, vec3 pa, vec3 pb, float r){
  vec3 ba = pb - pa; float len = length(ba);
  if (len < 1e-6) return sphI(ro, rd, pa, r);
  vec3 ax = ba / len, oa = ro - pa;
  float rda = dot(rd, ax), oaa = dot(oa, ax);
  vec3 rp = rd - ax * rda, op = oa - ax * oaa;
  float a = dot(rp, rp), b = dot(op, rp), c = dot(op, op) - r * r, h = b * b - a * c;
  if (h < 0.0) return -1.0;
  vec3 oc = rda > 0.0 ? oa : ro - pb;
  if (a > 1e-9) {
    float t = (-b - sqrt(h)) / a, y = oaa + t * rda;
    if (y > 0.0 && y < len) return t;
    oc = y <= 0.0 ? oa : ro - pb;
  }
  float b2 = dot(rd, oc), h2 = b2 * b2 - dot(oc, oc) + r * r;
  return h2 < 0.0 ? -1.0 : -b2 - sqrt(h2);
}
/* How much sun reaches p past the primitives (soft), and through amb how close one stands (a contact shade that shows
   in the shade too). Ghosts shade nothing. */
float primShade(vec3 p, int skip, out float amb){
  float sh = 1.0; amb = 1.0;
  for (int i = 0; i < u_nP; i++) {
    if (i == skip) continue;
    vec4 S = texelFetch(u_obj, ivec2(0, i), 0);
    vec3 oc = S.xyz - p; float d2 = dot(oc, oc), tp = dot(oc, u_sun), nr = S.w * 2.4 + 0.003, wr = S.w + 0.045 * max(tp, 0.0) + 0.001;
    bool nearP = d2 < nr * nr, onRay = tp > -S.w && d2 - tp * tp < wr * wr;
    if (!nearP && !onRay) continue;
    vec4 A = texelFetch(u_obj, ivec2(1, i), 0), B = texelFetch(u_obj, ivec2(2, i), 0);
    if (texelFetch(u_obj, ivec2(3, i), 0).w >= 2.0) continue;
    vec3 ba = B.xyz - A.xyz, pa = p - A.xyz; float baba = dot(ba, ba);
    if (onRay) {
      float oad = dot(pa, u_sun), dba = dot(u_sun, ba), den = baba - dba * dba;
      float ty = den > 1e-12 ? clamp((dot(pa, ba) - oad * dba) / den, 0.0, 1.0) : 0.0;
      vec3 q = A.xyz + ba * ty; float tx = max(dot(q - p, u_sun), 1e-4);
      float s = clamp(12.0 * (length(q - p - u_sun * tx) - A.w) / tx + 0.5, 0.0, 1.0);
      sh = min(sh, s * s * (3.0 - 2.0 * s));
    }
    if (nearP) {
      float h = baba > 1e-12 ? clamp(dot(pa, ba) / baba, 0.0, 1.0) : 0.0;
      amb = min(amb, clamp(0.4 + (length(pa - ba * h) - A.w) / (A.w * 1.6 + 0.002), 0.0, 1.0));
    }
  }
  return sh;
}
/* How much sun reaches p past the land. */
float landShade(vec3 p){
  float sh = 1.0, ts = 0.004;
  for (int k = 0; k < 30; k++) {
    vec3 q = p + u_sun * ts;
    if (q.y > ${TOP}) break;
    float dd = scene(q);
    if (dd < 0.0) return 0.0;
    sh = min(sh, 9.0 * dd / ts);
    ts += clamp(dd * 0.8, 0.004 + 0.03 * ts, 0.06);
    if (ts > 0.8 || sh < 0.02) break;
  }
  return clamp(sh, 0.0, 1.0);
}

/* ---- the land's colour before light ---- */
vec3 landColour(vec3 p, vec3 n, float t, bool inMap, bool lines, vec3 rd){
  float fp = t * u_px;                                      /* the width of a pixel on the land here */
  float g1 = vnoise(p.xz * 38.0 + 1.7), g2 = vnoise(p.xz * 170.0 + 7.3), g3 = vnoise(p.xz * 640.0);
  float grain = (g1 - 0.5) * clamp(1.0 - fp * 38.0, 0.0, 1.0) + (g2 - 0.5) * 0.6 * clamp(1.0 - fp * 170.0, 0.0, 1.0) + (g3 - 0.5) * 0.35 * clamp(1.0 - fp * 640.0, 0.0, 1.0);
  grain *= u_tone.z;
  float h = p.y / 0.25 + grain * 0.12;
  vec3 c = mix(u_l1, u_l2, smoothstep(0.16, 0.44, h));
  c = mix(c, u_l3, smoothstep(0.44, 0.72, h));
  c = mix(c, u_l4, smoothstep(0.76, 1.0, h));
  c = mix(u_l0, c, smoothstep(0.0, 0.012, p.y - u_water + grain * 0.008));       /* the shore follows the water */
  c *= 1.0 + grain * 0.28;
  c = mix(c, u_rock * (1.0 + grain * 0.35), smoothstep(0.24, 0.62, 1.0 - n.y) * 0.8);
  if (inMap) {
    /* where the land was cut below its first height it shows banded rock; where it was piled above, pale spoil */
    float dep = baseH(p.xz, vec4(1.0), vec2(1.0)) - p.y;
    float strata = 0.5 + 0.5 * sin(p.y * 330.0 + 2.0 * sin(p.x * 21.0) + 1.7 * sin(p.z * 17.0));
    c = mix(c, mix(u_cutA, u_cutB, strata) * (1.0 + grain * 0.3), smoothstep(0.0012, 0.02, dep) * 0.88);
    c = mix(c, u_spoil * (1.0 + grain * 0.3), smoothstep(0.0012, 0.018, -dep) * 0.5);
  }
  c = mix(c, u_bedC, 1.0 - smoothstep(0.0, 0.004, p.y - BED));
  c *= mix(0.74, 1.0, smoothstep(0.0, 0.0035, p.y - u_water));                      /* wet at the waterline */
  if (lines && u_fog.w > 0.0) {
    /* contour lines every 1.25 m, the tabletop map showing through; they fade where a pixel is wider than a gap */
    float ch = p.y / 0.0125, cw = fp / max(-dot(n, rd), 0.06) * sqrt(max(1.0 - n.y * n.y, 0.0)) / 0.0125 + 1e-4;
    float line = 1.0 - smoothstep(0.0, 1.4 * cw, abs(fract(ch - 0.5) - 0.5));
    float major = 1.0 - smoothstep(0.0, 1.4 * cw / 5.0, abs(fract(ch / 5.0 - 0.5) - 0.5));
    c *= 1.0 - (0.16 * line + 0.2 * major) * (1.0 - smoothstep(0.3, 0.8, cw)) * u_fog.w;
  }
  return c;
}

/* ---- ground decals: flat marks painted on whatever land is under them. Returns colour in rgb, cover in a. ---- */
vec4 decals(vec3 p, float t){
  vec3 acc = vec3(0.0); float cov = 0.0;
  float aa = clamp(t * u_px * 1.5, 0.0004, 0.02);
  for (int j = 0; j < u_nD; j++) {
    int row = ${MAX_PRIMS} + j;
    vec4 G = texelFetch(u_obj, ivec2(0, row), 0), S = texelFetch(u_obj, ivec2(1, row), 0);
    int ty = int(S.x); float R = S.y, W = S.z, m = 0.0;
    vec2 q = p.xz - G.xy;
    if (ty < 3) {
      float d = length(q);
      if (d > R + W + aa) continue;
      float edge = 1.0 - smoothstep(-aa, aa, abs(d - R) - W * 0.5), inside = 1.0 - smoothstep(-aa, aa, d - R);
      if (ty == 0) m = edge;
      else if (ty == 1) m = max(edge, inside * 0.42);
      else m = max(edge, max(inside * 0.16, (1.0 - smoothstep(-aa, aa, d - R * S.w)) * 0.62));
    } else {
      vec2 ba = G.zw - G.xy; float L = length(ba);
      if (L < 1e-6) continue;
      vec2 ax = ba / L; float u = dot(q, ax), v = dot(q, vec2(-ax.y, ax.x)), hw = W * 0.5;
      if (u < -hw - aa || u > L + hw + aa || abs(v) > hw * 1.6 + aa) continue;
      if (ty == 3) {
        float d = max(abs(v) - hw, max(-u, u - L));
        m = max((1.0 - smoothstep(-aa, aa, d)) * 0.36, 1.0 - smoothstep(-aa, aa, abs(d + aa) - aa));
      } else if (ty == 4) {
        float head = min(L, W * 1.5), us = u - (L - head);
        float shaft = max(abs(v) - hw * 0.45, max(-u, us));
        float tip = max(-us, abs(v) - hw * 1.5 * (1.0 - us / head));
        m = (1.0 - smoothstep(-aa, aa, min(shaft, tip))) * 0.85;
      } else {
        float d = max(abs(v) - hw, max(-u, u - L));
        float k = fract((u - abs(v) * 0.9) / (W * 0.9) - u_time * 1.3);
        m = (1.0 - smoothstep(-aa, aa, d)) * (0.14 + 0.72 * smoothstep(0.0, 0.12, k) * (1.0 - smoothstep(0.42, 0.54, k)));
      }
    }
    vec4 C = texelFetch(u_obj, ivec2(2, row), 0), X = texelFetch(u_obj, ivec2(3, row), 0);
    if (X.x > 0.5) m *= 0.62 + 0.38 * sin(u_time * 7.0);
    if (X.z > 0.0) m *= 1.0 - smoothstep(X.z, X.z * 1.6, abs(p.y - X.y));
    m *= C.a;
    acc = acc * (1.0 - m) + C.rgb * m; cov = cov * (1.0 - m) + m;
  }
  return vec4(acc, cov);
}

void main(){
  vec2 ndc = gl_FragCoord.xy / u_res * 2.0 - 1.0;
  vec3 rd = normalize(u_f + u_r * (ndc.x * u_tanf * u_aspect) + u_u * (ndc.y * u_tanf));
  vec3 ro = u_eye;
  bool odd = ((int(gl_FragCoord.x) + int(gl_FragCoord.y)) & 1) == 1;

  /* 1. the nearest primitive along the ray: once a pixel, not once a step */
  float tO = 1e9; int hitI = -1;
  for (int i = 0; i < u_nP; i++) {
    vec4 S = texelFetch(u_obj, ivec2(0, i), 0);
    vec3 oc = ro - S.xyz; float b = dot(oc, rd), c = dot(oc, oc) - S.w * S.w;
    if (c > 0.0 && b > 0.0) continue;
    float h = b * b - c;
    if (h < 0.0) continue;
    float tm = max(-b - sqrt(h), 0.0);
    if (tm > tO) continue;
    tm = max(tm - 0.5 * S.w - 1e-4, 0.0);          /* start a little outside, so a hit is never at distance nought */
    vec4 A = texelFetch(u_obj, ivec2(1, i), 0), B = texelFetch(u_obj, ivec2(2, i), 0);
    if (odd && texelFetch(u_obj, ivec2(3, i), 0).w >= 2.0) continue;          /* a ghost is drawn on every other pixel */
    vec3 r2 = ro + rd * tm;
    float t = B.w < 0.5 ? sphI(r2, rd, A.xyz, A.w) : capI(r2, rd, A.xyz, B.xyz, A.w);
    if (t > 0.0 && tm + t < tO) { tO = tm + t; hitI = i; }
  }

  /* 2. the land, from where the ray enters the box to where it leaves, or to the primitive, or to a little way under the water */
  vec3 sd = vec3(abs(rd.x) < 1e-6 ? 1e-6 : rd.x, abs(rd.y) < 1e-6 ? 1e-6 : rd.y, abs(rd.z) < 1e-6 ? 1e-6 : rd.z);
  vec3 inv = 1.0 / sd, t0 = (BOXLO - ro) * inv, t1 = (BOXHI - ro) * inv, tn = min(t0, t1), tf = max(t0, t1);
  float ta = max(max(tn.x, tn.y), max(tn.z, 0.0)), tb = min(min(tf.x, tf.y), tf.z);
  float tw = (rd.y < 0.0 && ro.y > u_water) ? (u_water - ro.y) / rd.y : -1.0;
  float tEnd = min(tb, tO);
  if (tw > 0.0) tEnd = min(tEnd, tw + ${WDEEP});
  bool hit = false, inside = false, exact = false;
  float t = ta, f = 1.0, tp = ta;
  if (ta < tEnd) {
    f = scene(ro + rd * t);
    if (f < 0.0) { hit = true; inside = true; }
    else {
      bool ran = true;
      for (int i = 0; i < ${steps}; i++) {
        /* no step is shorter than a pixel is wide there, and none longer than a slope the size of the view could hide */
        tp = t; t += clamp(f * 0.6, max(0.0011, t * u_px * 0.9), 0.045 + 0.09 * t);
        bool last = t >= tEnd;
        if (last) t = tEnd;
        f = scene(ro + rd * t);
        if (f < 0.0) {
          float a = tp, b = t;
          int halvings = u_debug > 0.5 ? 20 : 6;            /* a check wants the surface itself; a picture does not */
          for (int k = 0; k < halvings; k++) { float m = 0.5 * (a + b); if (scene(ro + rd * m) < 0.0) b = m; else a = m; }
          t = a; hit = true; exact = true; ran = false; break;
        }
        if (last) { ran = false; break; }
      }
      /* out of steps: the ray has been skimming the ground the whole way, so this is ground, not a hole. Only a ray
         that is still well clear of the land and climbing is let go on to the sky. */
      if (ran && (rd.y < 0.0 || f < 0.004 + 0.03 * t)) hit = true;
    }
  }

  int kind = 0;                               /* 0 sky, 1 land, 2 primitive, 3 the flat bed beyond the scenery */
  if (hit) kind = 1;
  else if (tO < 1e8) { kind = 2; t = tO; }
  else if (rd.y < 0.0 && ro.y > BED) { kind = 3; t = (BED - ro.y) / rd.y; }

  /* for checks: the distance to the land as three bytes of a fraction of 4, nothing else drawn */
  if (u_debug > 0.5) { vec3 e = fract(clamp(exact ? t / 4.0 : 0.0, 0.0, 0.999999) * vec3(1.0, 255.0, 65025.0)); e.xy -= e.yz / 255.0; o = vec4(e, 1.0); return; }

  vec3 col; float tv = 1e9;
  if (kind == 0) col = sky(rd, 1.0);
  else {
    vec3 p = ro + rd * t, n = vec3(0.0, 1.0, 0.0), alb = u_bedC; float ao = 1.0, em = 0.0; bool ghost = false;
    bool wet = tw > 0.0 && tw < t;
    vec3 ps = wet ? ro + rd * tw : p;        /* the point that shows: where shadows and decals are taken */
    bool inMap = p.x >= 0.0 && p.x <= 1.0 && p.z >= 0.0 && p.z <= 1.0;
    if (kind == 1) {
      if (!inside) {
        n = grad(p, clamp(t * u_px * 1.2, 0.0012, 0.006));
        float occ = 0.0, sca = 1.0;
        for (int k = 1; k <= 3; k++) { float hh = 0.007 * float(k); occ += (hh - scene(p + n * hh)) * sca; sca *= 0.7; }
        ao = clamp(1.0 - 20.0 * occ, 0.32, 1.0);
      }
      alb = landColour(p, n, t, inMap, !inside, rd);
    } else if (kind == 2) {
      vec4 A = texelFetch(u_obj, ivec2(1, hitI), 0), B = texelFetch(u_obj, ivec2(2, hitI), 0), C = texelFetch(u_obj, ivec2(3, hitI), 0);
      vec3 ba = B.xyz - A.xyz, pa = p - A.xyz; float baba = dot(ba, ba);
      n = normalize(pa - ba * (baba > 1e-12 ? clamp(dot(pa, ba) / baba, 0.0, 1.0) : 0.0));
      alb = C.rgb; ghost = C.w >= 2.0; em = clamp(C.w - (ghost ? 2.0 : 0.0), 0.0, 1.0);
      ao = mix(0.5, 1.0, clamp(scene(p) / 0.006, 0.0, 1.0));     /* darker where it meets the ground */
    }
    vec3 sn = wet ? vec3(0.0, 1.0, 0.0) : n;
    float dif = max(dot(n, u_sun), 0.0), pamb = 1.0;
    float sh = primShade(ps + sn * 0.0006, kind == 2 ? hitI : -1, pamb);
    if (u_shadow > 0.5 && (dif > 0.0 || wet) && sh > 0.01 && all(greaterThan(ps, BOXLO)) && all(lessThan(ps, BOXHI))) sh *= landShade(ps + sn * 0.0025);
    if (inside) { sh = 0.0; ao = 0.6; }
    vec2 sunH = normalize(u_sun.xz + vec2(1e-6));
    /* figures take a little more of the sky than the land does, so they read against it in the shade */
    vec3 lit = alb * (u_ambC * (0.66 + 0.34 * n.y) * (kind == 2 ? 1.35 : 1.0) * ao * pamb + u_sunC * dif * sh);
    /* what the sun does not reach still sees the bright horizon under it, and the lit ground opposite */
    lit += alb * ao * pamb * (u_skyGlow * 0.16 * max(dot(n.xz, sunH) + 0.25, 0.0) + u_sunC * 0.05 * max(-dot(n.xz, sunH), 0.0));
    if (kind == 2) {
      float rim = 1.0 - max(dot(n, -rd), 0.0); rim *= rim * rim;
      lit += rim * (u_ambC * 0.7 + u_sunC * 0.3 * sh) * (0.4 + 0.6 * alb);
      lit = mix(lit, alb * 1.45, em);
      if (ghost) lit = mix(lit, u_ambC * 1.7 + alb * 0.25, 0.45) + rim * 0.3;
    }
    tv = t;
    if (wet) {
      /* the water: what is under it tinted by how far the ray went through, the sky mirrored on top, a moving glint */
      float depth = clamp((t - tw) / 0.07, 0.0, 1.0);
      vec2 q = ps.xz * 85.0; float calm = clamp(1.0 - tw * u_px * 85.0 / max(-rd.y, 0.03) * 0.5, 0.0, 1.0);      /* ripples too fine to see are left out */
      vec2 rp = vec2(vnoise(q + vec2(u_time * 0.55, u_time * 0.31)) - vnoise(q * 1.9 - vec2(u_time * 0.42, -u_time * 0.5)),
                     vnoise(q.yx * 1.3 + vec2(-u_time * 0.47, u_time * 0.4)) - vnoise(q.yx * 2.3 + vec2(u_time * 0.36, u_time * 0.44)));
      vec3 nw = normalize(vec3(rp.x * 0.16 * calm, 1.0, rp.y * 0.16 * calm));
      float fres = 0.03 + 0.97 * pow(1.0 - max(dot(-rd, nw), 0.0), 5.0);
      vec3 R = reflect(rd, nw); R.y = abs(R.y);
      vec3 body = mix(u_w0, u_w1, depth) * (u_ambC * 1.15 + u_sunC * 0.55 * max(u_sun.y, 0.0) * (0.3 + 0.7 * sh));
      lit = mix(lit * mix(vec3(1.0), u_w0 * 1.6, 0.6), body, 0.5 + 0.45 * depth);
      lit = mix(lit, sky(R, 0.0), fres * 0.85);
      float gt = max(dot(R, u_sun), 0.0), gt2 = gt * gt, gt8 = gt2 * gt2 * gt2 * gt2, gt64 = gt8 * gt8 * gt8 * gt8 * gt8 * gt8 * gt8 * gt8;
      lit += u_sunC * sh * (gt64 * gt64 * gt64 * 1.3 + gt64 * 0.22);
      lit += (1.0 - smoothstep(0.0, 0.004, t - tw)) * (kind == 1 ? 0.22 : 0.12) * (u_ambC + u_sunC * 0.6 * sh);      /* the waterline */
      tv = tw;
    }
    if (kind != 2) { vec4 dc = decals(ps, tv); lit = lit * (1.0 - dc.a) + dc.rgb * (1.05 + 0.5 * max(max(lit.r, lit.g), lit.b)); }
    lit = mix(lit, airC(rd), 1.0 - exp(-max(tv - u_fog.y, 0.0) * u_fog.x));
    col = lit;
  }
  col *= u_tone.x;
  col = mix(col, 0.72 + 0.28 * (1.0 - exp(-(col - 0.72) / 0.28)), step(0.72, col));                  /* a soft shoulder, no hard clip */
  col += (hash(gl_FragCoord.xy + fract(u_time) * 61.0) - 0.5) / 255.0;                                /* no bands in the sky */
  /* alpha carries how far the ray went, coarsely, so the sprites can hide behind hills */
  o = vec4(col, clamp(log2(1.0 + tv * 64.0) / 8.0, 0.0, 1.0));
}`;
  const DFS = marchSource(STEPS);

  const BFS = `#version 300 es
precision highp float; uniform sampler2D u_t; uniform vec2 u_res; out vec4 o;
void main(){ o = vec4(texture(u_t, gl_FragCoord.xy / u_res).rgb, 1.0); }`;
  const PVS = `#version 300 es
precision highp float;
layout(location=0) in vec4 a_p; layout(location=1) in vec4 a_c;
uniform mat4 u_vp; uniform float u_px; uniform vec3 u_eye;
out vec4 v_c; out float v_d;
void main(){ v_c = a_c; v_d = distance(a_p.xyz, u_eye); gl_Position = u_vp * vec4(a_p.xyz, 1.0); gl_PointSize = clamp(a_p.w * u_px / max(gl_Position.w, 1e-4), 1.0, 256.0); }`;
  const PFS = `#version 300 es
precision highp float;
uniform sampler2D u_t; uniform vec2 u_res;
in vec4 v_c; in float v_d; out vec4 o;
void main(){
  vec2 q = gl_PointCoord * 2.0 - 1.0; float d = dot(q, q); if (d > 1.0) discard;
  float sd = (exp2(texture(u_t, gl_FragCoord.xy / u_res).a * 8.0) - 1.0) / 64.0, tol = (1.0 + 64.0 * sd) * 5e-4;
  float a = (1.0 - d); a *= a * (1.0 - smoothstep(sd + tol, sd + 3.0 * tol, v_d));
  o = vec4(v_c.rgb * v_c.a * a, 0.0);
}`;

  function program(gl, vs, fs) {
    const mk = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader compile: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('shader link: ' + gl.getProgramInfoLog(p));
    const u = {},
      n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i),
        name = info.name.replace(/\[0\]$/, '');
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }

  /* ---------------------------------------------------------------- looks */
  /* A look is plain data: every colour the scene uses that is not an object's own. Colours are display values (no
     gamma step), r g b each about 0..1; the sun may go above 1. Anything a look leaves out is taken from dusk. */
  const LOOKS = {
    /* a clear dusk: warm low sun, cool shadow, ink sky */
    dusk: {
      sunDir: [-0.62, 0.46, 0.38] /* toward the sun; any length */,
      sun: [1.46, 0.9, 0.54] /* sunlight */,
      ambient: [0.31, 0.41, 0.84] /* light from the sky: the colour of shade */,
      skyTop: [0.035, 0.06, 0.17],
      skyMid: [0.15, 0.19, 0.4],
      skyHorizon: [0.5, 0.38, 0.5] /* the horizon away from the sun */,
      skyGlow: [1.05, 0.58, 0.32] /* the horizon under the sun */,
      sunSize: 0.035 /* the disc's radius, radians */,
      fog: [0.24, 0.26, 0.42],
      fogDensity: 0.55,
      fogStart: 0.05,
      fogSky: 0.8 /* 0: distance fades to fog; 1: to the horizon's colour in that direction */,
      land: [
        [0.8, 0.68, 0.5],
        [0.47, 0.5, 0.3],
        [0.7, 0.56, 0.34],
        [0.66, 0.4, 0.3],
        [0.9, 0.82, 0.74],
      ] /* shore, low, mid, high, peak */,
      rock: [0.53, 0.39, 0.34],
      cutDark: [0.27, 0.17, 0.16],
      cutLight: [0.54, 0.36, 0.27],
      spoil: [0.86, 0.74, 0.6],
      bed: [0.1, 0.1, 0.16],
      waterShallow: [0.18, 0.44, 0.52],
      waterDeep: [0.04, 0.1, 0.24],
      contour: 0.3,
      grain: 1,
      exposure: 1.08,
    },
    /* a second look, to show that nothing above is baked in: high sun, pale air */
    noon: {
      sunDir: [-0.35, 0.85, 0.3],
      sun: [1.12, 1.04, 0.92],
      ambient: [0.36, 0.44, 0.6],
      skyTop: [0.16, 0.34, 0.68],
      skyMid: [0.38, 0.58, 0.84],
      skyHorizon: [0.74, 0.82, 0.9],
      skyGlow: [0.9, 0.9, 0.86],
      sunSize: 0.03,
      fog: [0.7, 0.78, 0.88],
      fogDensity: 0.4,
      fogStart: 0.08,
      fogSky: 0.6,
      land: [
        [0.84, 0.76, 0.56],
        [0.46, 0.6, 0.36],
        [0.68, 0.64, 0.4],
        [0.62, 0.46, 0.36],
        [0.92, 0.9, 0.86],
      ],
      waterShallow: [0.22, 0.56, 0.6],
      waterDeep: [0.05, 0.18, 0.34],
      contour: 0.35,
    },
  };
  function look(over) {
    return Object.assign({}, LOOKS.dusk, over || {});
  }

  /* ------------------------------------------------------------- renderer */
  function Renderer(canvas, opts) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    if (!gl) return null;
    /* 32-bit heights with the card's own filtering where it offers it; 16-bit otherwise (finer than a centimetre either way) */
    const floatLinear = !(opts && opts.half) && !!gl.getExtension('OES_texture_float_linear');
    const steps = Math.max(16, Math.min(400, Math.round((opts && opts.steps) || STEPS)));
    const march = program(gl, DVS, steps === STEPS ? DFS : marchSource(steps)),
      blit = program(gl, DVS, BFS),
      pts = program(gl, PVS, PFS);

    const tex = (unit, internal, format, w, h, filter) => {
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        internal,
        w,
        h,
        0,
        format,
        internal === gl.RGBA8 ? gl.UNSIGNED_BYTE : gl.FLOAT,
        null,
      );
      return { t, unit, format, w, h };
    };
    const put = (x, data) => {
      gl.activeTexture(gl.TEXTURE0 + x.unit);
      gl.bindTexture(gl.TEXTURE_2D, x.t);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, x.w, x.h, x.format, gl.FLOAT, data);
    };
    const bandFmt = floatLinear ? gl.RGBA32F : gl.RGBA16F;
    const tBa = tex(0, bandFmt, gl.RGBA, N, N, gl.LINEAR),
      tBb = tex(1, bandFmt, gl.RGBA, N, N, gl.LINEAR);
    const tAt = tex(2, gl.RGBA32F, gl.RGBA, TL.DEEP_W, TL.DEEP_MAX, gl.NEAREST),
      tTi = tex(3, gl.R32F, gl.RED, TL.DEEP_K, TL.TS * TL.TS, gl.NEAREST);
    const tWt = tex(4, floatLinear ? gl.R32F : gl.R16F, gl.RED, TL.WV.NR, TL.WV.NT, gl.LINEAR);
    const tOb = tex(5, gl.RGBA32F, gl.RGBA, OBJ_W, OBJ_H, gl.NEAREST);
    const tFb = tex(7, gl.RGBA8, gl.RGBA, 4, 4, gl.LINEAR),
      fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tFb.t, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    put(tTi, new Float32Array(TL.DEEP_K * TL.TS * TL.TS).fill(-1)); /* until setLand: no sources anywhere */
    const vao = gl.createVertexArray();
    const obj = new Float32Array(OBJ_W * OBJ_H * 4);

    const pvao = gl.createVertexArray();
    gl.bindVertexArray(pvao);
    const pb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pb);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_PARTICLES * 32, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
    gl.bindVertexArray(null);

    let fbW = 4,
      fbH = 4,
      hasWorld = false;
    const v3 = (loc, a) => gl.uniform3f(loc, a[0], a[1], a[2]);

    return {
      gl,
      floatLinear,
      steps,
      MAX_PRIMS,
      MAX_DECALS,
      MAX_PARTICLES,
      /* the untouched land's six octave maps and the ring-wave table: once per world */
      setWorld(world) {
        const a = new Float32Array(N * N * 4),
          b = new Float32Array(N * N * 4),
          B = world.bands;
        for (let i = 0; i < N * N; i++) {
          a[i * 4] = B[0][i];
          a[i * 4 + 1] = B[1][i];
          a[i * 4 + 2] = B[2][i];
          a[i * 4 + 3] = B[3][i];
          b[i * 4] = B[4][i];
          b[i * 4 + 1] = B[5][i];
        }
        put(tBa, a);
        put(tBb, b);
        put(tWt, TL.waveTable());
        hasWorld = true;
      },
      /* the sources: after every set.pack() */
      setLand(set) {
        put(tAt, set.data);
        put(tTi, set.tiles);
      },
      /* One frame. Returns false when it could not draw (no world yet, no camera, a lost context, or a buffer the device
         cannot make). o.debug draws no picture: each pixel is the distance to the land along its ray, t / 4 as a
         fraction in three bytes (r + g / 255 + b / 65025, each byte / 255), 0 where the ray met none. For checks. */
      draw(o) {
        if (!hasWorld || !o || !o.cam || gl.isContextLost()) return false;
        const cam = o.cam,
          L = o.look || LOOKS.dusk,
          D = LOOKS.dusk,
          lk = (k) => (L[k] === undefined ? D[k] : L[k]);
        const scale = Math.min(2, Math.max(0.1, o.scale || 1));
        const w = Math.max(8, Math.round(canvas.width * scale)),
          h = Math.max(8, Math.round(canvas.height * scale));
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        if (w !== fbW || h !== fbH) {
          gl.activeTexture(gl.TEXTURE7);
          gl.bindTexture(gl.TEXTURE_2D, tFb.t);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          /* a buffer the device cannot make must not pass for a frame drawn in no time */
          if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
            fbW = fbH = 0;
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return false;
          }
          fbW = w;
          fbH = h;
        }
        /* primitives and decals go up as one small texture: a row each, a bounding sphere in front of each primitive */
        const debug = !!o.debug;
        const nP = debug
            ? 0
            : Math.max(0, Math.min(MAX_PRIMS, o.nPrims | 0, o.prims ? Math.floor(o.prims.length / PRIM_FLOATS) : 0)),
          P = o.prims;
        for (let i = 0; i < nP; i++) {
          const s = i * PRIM_FLOATS,
            k = i * 16,
            cap = P[s + 7] >= 0.5,
            r = P[s + 3];
          const ax = P[s],
            ay = P[s + 1],
            az = P[s + 2],
            bx = cap ? P[s + 4] : ax,
            by = cap ? P[s + 5] : ay,
            bz = cap ? P[s + 6] : az;
          obj[k] = (ax + bx) * 0.5;
          obj[k + 1] = (ay + by) * 0.5;
          obj[k + 2] = (az + bz) * 0.5;
          obj[k + 3] = 0.5 * Math.hypot(bx - ax, by - ay, bz - az) + r;
          obj[k + 4] = ax;
          obj[k + 5] = ay;
          obj[k + 6] = az;
          obj[k + 7] = r;
          obj[k + 8] = bx;
          obj[k + 9] = by;
          obj[k + 10] = bz;
          obj[k + 11] = cap ? 1 : 0;
          obj[k + 12] = P[s + 8];
          obj[k + 13] = P[s + 9];
          obj[k + 14] = P[s + 10];
          obj[k + 15] = P[s + 11];
        }
        const dl = o.decals || [],
          nD = debug ? 0 : Math.min(MAX_DECALS, dl.length);
        for (let j = 0; j < nD; j++) {
          const d = dl[j],
            k = (MAX_PRIMS + j) * 16,
            c = d.col || [1, 1, 1];
          obj[k] = d.x;
          obj[k + 1] = d.z;
          obj[k + 2] = d.x2 === undefined ? d.x : d.x2;
          obj[k + 3] = d.z2 === undefined ? d.z : d.z2;
          obj[k + 4] = d.type | 0;
          obj[k + 5] = d.r || 0;
          obj[k + 6] = d.w === undefined ? 0.004 : d.w;
          obj[k + 7] = d.t === undefined ? 1 : d.t;
          obj[k + 8] = c[0];
          obj[k + 9] = c[1];
          obj[k + 10] = c[2];
          obj[k + 11] = d.a === undefined ? 0.8 : d.a;
          obj[k + 12] = d.pulse ? 1 : 0;
          obj[k + 13] = d.y || 0;
          obj[k + 14] = d.h || 0;
          obj[k + 15] = 0;
        }
        put(tOb, obj);

        gl.viewport(0, 0, w, h);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);
        const u = march.u;
        gl.useProgram(march.p);
        gl.uniform1i(u.u_ba, 0);
        gl.uniform1i(u.u_bb, 1);
        gl.uniform1i(u.u_atoms, 2);
        gl.uniform1i(u.u_tiles, 3);
        gl.uniform1i(u.u_wtab, 4);
        gl.uniform1i(u.u_obj, 5);
        v3(u.u_eye, cam.eye);
        v3(u.u_r, cam.r);
        v3(u.u_u, cam.u);
        v3(u.u_f, cam.f);
        gl.uniform2f(u.u_res, w, h);
        gl.uniform1f(u.u_tanf, cam.tanf);
        gl.uniform1f(u.u_aspect, cam.aspect);
        gl.uniform1f(u.u_px, (2 * cam.tanf) / h);
        gl.uniform1f(u.u_water, debug || o.water === undefined || o.water === null ? -1 : o.water);
        gl.uniform1f(u.u_debug, debug ? 1 : 0);
        gl.uniform1f(u.u_time, (o.time || 0) % 3600);
        gl.uniform1f(u.u_shadow, o.shadows === false ? 0 : 1);
        gl.uniform1i(u.u_nP, nP);
        gl.uniform1i(u.u_nD, nD);
        const sd = lk('sunDir'),
          sl = Math.hypot(sd[0], sd[1], sd[2]) || 1,
          land = lk('land');
        gl.uniform3f(u.u_sun, sd[0] / sl, sd[1] / sl, sd[2] / sl);
        v3(u.u_sunC, lk('sun'));
        v3(u.u_ambC, lk('ambient'));
        v3(u.u_skyTop, lk('skyTop'));
        v3(u.u_skyMid, lk('skyMid'));
        v3(u.u_skyHor, lk('skyHorizon'));
        v3(u.u_skyGlow, lk('skyGlow'));
        v3(u.u_fogC, lk('fog'));
        v3(u.u_l0, land[0]);
        v3(u.u_l1, land[1]);
        v3(u.u_l2, land[2]);
        v3(u.u_l3, land[3]);
        v3(u.u_l4, land[4]);
        v3(u.u_rock, lk('rock'));
        v3(u.u_cutA, lk('cutDark'));
        v3(u.u_cutB, lk('cutLight'));
        v3(u.u_spoil, lk('spoil'));
        v3(u.u_bedC, lk('bed'));
        v3(u.u_w0, lk('waterShallow'));
        v3(u.u_w1, lk('waterDeep'));
        gl.uniform4f(u.u_fog, lk('fogDensity'), lk('fogStart'), Math.cos(lk('sunSize')), lk('contour'));
        gl.uniform4f(u.u_tone, lk('exposure'), lk('fogSky'), lk('grain'), 0);
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        /* stretch the buffer over the canvas, then the sprites on top */
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.useProgram(blit.p);
        gl.uniform1i(blit.u.u_t, 7);
        gl.uniform2f(blit.u.u_res, canvas.width, canvas.height);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const nS = debug
          ? 0
          : Math.max(
              0,
              Math.min(MAX_PARTICLES, o.nParticles | 0, o.particles ? Math.floor(o.particles.length / 8) : 0),
            );
        if (nS > 0 && cam.vp) {
          gl.useProgram(pts.p);
          gl.uniformMatrix4fv(pts.u.u_vp, false, cam.vp);
          gl.uniform1f(pts.u.u_px, canvas.height / (2 * cam.tanf));
          v3(pts.u.u_eye, cam.eye);
          gl.uniform1i(pts.u.u_t, 7);
          gl.uniform2f(pts.u.u_res, canvas.width, canvas.height);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE);
          gl.bindVertexArray(pvao);
          gl.bindBuffer(gl.ARRAY_BUFFER, pb);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, o.particles.subarray(0, nS * 8));
          gl.drawArrays(gl.POINTS, 0, nS);
          gl.disable(gl.BLEND);
        }
        gl.bindVertexArray(null);
        return true;
      },
      /* canvas to its CSS size times the screen's pixel ratio (2 at most) */
      resize() {
        const dpr = Math.min(g.devicePixelRatio || 1, 2),
          w = Math.max(2, Math.round(canvas.clientWidth * dpr)),
          h = Math.max(2, Math.round(canvas.clientHeight * dpr));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
      },
      gpuName() {
        const d = gl.getExtension('WEBGL_debug_renderer_info');
        return String((d && gl.getParameter(d.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || 'unknown');
      },
      /* Wait for the GPU to finish what it was sent: only for timing a frame honestly. */
      finish() {
        const px = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px;
      },
      /* The canvas as it was just drawn, top row last (WebGL order): call straight after draw(), in the same task. */
      readPixels() {
        const px = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px;
      },
    };
  }

  /* --------------------------------------------------------------- camera */
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const CAM_CLEAR = 0.004,
    CAM_NEAR = 0.002,
    CAM_FAR = 8;

  /* A camera from an eye and a point to look at. fov is the vertical field of view in radians. */
  function lookCam(eye, at, aspect, fov, yaw) {
    fov = fov || 0.9;
    aspect = aspect || 1;
    let f = [at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]];
    if (Math.hypot(f[0], f[1], f[2]) < 1e-9) f = [Math.cos(yaw || 0), 0, Math.sin(yaw || 0)];
    f = norm(f);
    /* east is on the right when looking north: right = up x forward */
    let r = cross([0, 1, 0], f);
    if (Math.hypot(r[0], r[1], r[2]) < 1e-6) r = [Math.sin(yaw || 0), 0, -Math.cos(yaw || 0)];
    r = norm(r);
    const u = cross(f, r),
      tanf = Math.tan(fov / 2),
      e = eye;
    const A = (CAM_FAR + CAM_NEAR) / (CAM_FAR - CAM_NEAR),
      B = (-2 * CAM_FAR * CAM_NEAR) / (CAM_FAR - CAM_NEAR),
      sx = 1 / (tanf * aspect),
      sy = 1 / tanf;
    const vp = new Float32Array([
      r[0] * sx,
      u[0] * sy,
      f[0] * A,
      f[0],
      r[1] * sx,
      u[1] * sy,
      f[1] * A,
      f[1],
      r[2] * sx,
      u[2] * sy,
      f[2] * A,
      f[2],
      -dot(r, e) * sx,
      -dot(u, e) * sy,
      -dot(f, e) * A + B,
      -dot(f, e),
    ]);
    return { eye: [e[0], e[1], e[2]], f, r, u, tanf, aspect, fov, vp };
  }
  /* A third-person camera: behind and above target, looking at it, and never inside the ground.
     target [x, y, z] is what to look at (a pilot's chest, not its feet). yaw is the way the camera faces (0 = +x,
     growing toward +z); pitch is how far it looks down, radians; dist is the boom's length. set is the TL.DeepSet
     (after set.frame), or null for no ground test. water, optional, is a height the eye stays above.
     If the wanted eye is in the ground it is lifted straight up until it is clear; if the ground then stands between
     eye and target the boom is shortened to the last clear point (and lifted clear again). The result's dist is the
     distance from eye to target actually used; the camera always looks straight at the target. */
  function followCam(target, yaw, pitch, dist, set, aspect, fov, water) {
    const cp = Math.cos(pitch),
      sp = Math.sin(pitch),
      tx = target[0],
      ty = target[1],
      tz = target[2];
    let ex = tx - Math.cos(yaw) * cp * dist,
      ey = ty + sp * dist,
      ez = tz - Math.sin(yaw) * cp * dist;
    if (set) {
      const lift = () => {
        for (let n = 0; n < 220 && set.field(ex, ey, ez) < CAM_CLEAR; n++) ey += 0.003;
      };
      lift();
      /* the first stretch of the boom is not tested: the target itself may be on the ground or a little in it */
      const dx = ex - tx,
        dy = ey - ty,
        dz = ez - tz,
        len = Math.hypot(dx, dy, dz),
        n = Math.min(96, Math.max(8, Math.ceil(len / 0.003))),
        skip = Math.min(0.012, 0.25 * len);
      let ok = len > 0 ? skip / len : 0,
        blocked = false;
      for (let i = 1; i <= n; i++) {
        const s = i / n;
        if (s * len < skip) continue;
        if (set.field(tx + dx * s, ty + dy * s, tz + dz * s) < 0) {
          blocked = true;
          break;
        }
        ok = s;
      }
      if (blocked) {
        ex = tx + dx * ok;
        ey = ty + dy * ok;
        ez = tz + dz * ok;
        lift();
      }
    }
    if (water !== undefined && water !== null && ey < water + CAM_CLEAR) ey = water + CAM_CLEAR;
    const c = lookCam([ex, ey, ez], target, aspect, fov, yaw);
    c.dist = Math.hypot(ex - tx, ey - ty, ez - tz);
    c.yaw = yaw;
    c.pitch = pitch;
    return c;
  }
  /* Where a map point lands on the screen: x from the left edge, y from the top, both 0..1. behind is true when the
     point is behind the eye (x and y then mean nothing). depth is the distance along the view. */
  function project(cam, p) {
    const d = [p[0] - cam.eye[0], p[1] - cam.eye[1], p[2] - cam.eye[2]],
      z = dot(d, cam.f);
    if (z <= 1e-6) return { x: 0.5, y: 0.5, behind: true, depth: z };
    return {
      x: 0.5 + (0.5 * dot(d, cam.r)) / (z * cam.tanf * cam.aspect),
      y: 0.5 - (0.5 * dot(d, cam.u)) / (z * cam.tanf),
      behind: false,
      depth: z,
    };
  }
  /* The ray under a screen point (the same 0..1 units as project): o is the eye, d a unit direction.
     For aiming: set.pick(o[0], o[1], o[2], d[0], d[1], d[2]). */
  function pickRay(cam, sx, sy) {
    const nx = (sx * 2 - 1) * cam.tanf * cam.aspect,
      ny = (1 - sy * 2) * cam.tanf;
    return {
      o: [cam.eye[0], cam.eye[1], cam.eye[2]],
      d: norm([
        cam.f[0] + cam.r[0] * nx + cam.u[0] * ny,
        cam.f[1] + cam.r[1] * nx + cam.u[1] * ny,
        cam.f[2] + cam.r[2] * nx + cam.u[2] * ny,
      ]),
    };
  }

  /* ----------------------------------------------- building with primitives */
  /* Each primitive is 12 floats: ax, ay, az, radius, bx, by, bz, kind (0 sphere, 1 capsule), r, g, b, flags.
     flags: how much the colour glows unlit, 0..1; add 2 for a ghost (a Hidden unit, drawn on every other pixel).
     These helpers write primitive number i of out and return i + 1; they write nothing and return i when out is full. */
  function sphere(out, i, x, y, z, radius, col, flags) {
    const k = i * PRIM_FLOATS;
    if (k + PRIM_FLOATS > out.length) return i;
    out[k] = x;
    out[k + 1] = y;
    out[k + 2] = z;
    out[k + 3] = radius;
    out[k + 4] = x;
    out[k + 5] = y;
    out[k + 6] = z;
    out[k + 7] = 0;
    out[k + 8] = col[0];
    out[k + 9] = col[1];
    out[k + 10] = col[2];
    out[k + 11] = flags || 0;
    return i + 1;
  }
  function capsule(out, i, ax, ay, az, bx, by, bz, radius, col, flags) {
    const k = i * PRIM_FLOATS;
    if (k + PRIM_FLOATS > out.length) return i;
    out[k] = ax;
    out[k + 1] = ay;
    out[k + 2] = az;
    out[k + 3] = radius;
    out[k + 4] = bx;
    out[k + 5] = by;
    out[k + 6] = bz;
    out[k + 7] = 1;
    out[k + 8] = col[0];
    out[k + 9] = col[1];
    out[k + 10] = col[2];
    out[k + 11] = flags || 0;
    return i + 1;
  }
  const FIGURE_PRIMS = 8;
  /* A pilot as a capsule figure: torso, head, two arms, two thighs, two shins. Eight primitives.
       out     Float32Array of primitives; offset is the primitive number to start at
       pos     [x, y, z] of the ground under the feet
       yaw     the way it faces: 0 = +x, growing toward +z
       scale   its height standing, in map units (a pilot is 0.018)
       colour  [r, g, b] of the suit
       pose    optional { phase, stride, lean, crouch, armUp, flags, head }
               phase   where it is in its stride, radians (one full step of both legs every 2 pi)
               stride  0 standing .. 1 running
               lean    extra forward lean, radians
               crouch  0..1, knees bent
               armUp   0..1, the right arm raised to the front (a cast)
               flags   added to every primitive's flags (glow 0..1, +2 ghost)
               head    [r, g, b] for the head; otherwise a paler suit colour
     Returns the next free primitive number (offset + 8), or offset if out has no room. The lowest foot is on pos.y. */
  function figure(out, offset, pos, yaw, scale, colour, pose) {
    if ((offset + FIGURE_PRIMS) * PRIM_FLOATS > out.length) return offset;
    const q = pose || {},
      H = scale,
      ph = q.phase || 0,
      st = q.stride || 0,
      cr = q.crouch || 0,
      fl = q.flags || 0,
      up = q.armUp || 0;
    const c = Math.cos(yaw),
      s = Math.sin(yaw);
    /* a point in the figure's own frame: f forward, h up, d to its right */
    let lift = 0;
    const X = (f, d) => pos[0] + c * f + s * d,
      Y = (h) => pos[1] + h + lift,
      Z = (f, d) => pos[2] + s * f - c * d;
    const rl = 0.052 * H,
      ra = 0.042 * H,
      rt = 0.105 * H,
      rh = 0.088 * H,
      L1 = 0.24 * H,
      L2 = 0.25 * H,
      La = 0.3 * H;
    const lean = (q.lean || 0) + 0.2 * st + 0.25 * cr,
      hipH = 0.5 * H,
      sl = Math.sin(lean),
      cl = Math.cos(lean);
    const leg = (sgn) => {
      const sw = sgn * Math.sin(ph),
        th = 0.75 * st * sw + 0.55 * cr,
        bend = st * (0.35 + 0.75 * Math.max(0, -sgn * Math.cos(ph))) + 1.1 * cr;
      const kf = Math.sin(th) * L1,
        kh = hipH - Math.cos(th) * L1,
        a2 = th - bend;
      return { kf, kh, ff: kf + Math.sin(a2) * L2, fh: kh - Math.cos(a2) * L2 };
    };
    const lg = [leg(1), leg(-1)];
    lift = rl - Math.min(lg[0].fh, lg[1].fh); /* the lower foot rests on the ground */
    const dark = [colour[0] * 0.62, colour[1] * 0.62, colour[2] * 0.62];
    const head = q.head || [0.35 + 0.65 * colour[0], 0.33 + 0.6 * colour[1], 0.3 + 0.55 * colour[2]];
    let i = offset;
    /* torso from the hips to the chest, leaning forward */
    const chF = sl * 0.27 * H,
      chH = hipH + cl * 0.27 * H,
      nkF = sl * 0.42 * H,
      nkH = hipH + cl * 0.42 * H;
    i = capsule(out, i, X(0, 0), Y(hipH + 0.03 * H), Z(0, 0), X(chF, 0), Y(chH), Z(chF, 0), rt, colour, fl);
    i = sphere(out, i, X(nkF + 0.01 * H, 0), Y(nkH + 0.03 * H), Z(nkF + 0.01 * H, 0), rh, head, fl);
    for (let k = 0; k < 2; k++) {
      const sgn = k ? -1 : 1,
        d = sgn * 0.155 * H;
      let a = -0.8 * st * sgn * Math.sin(ph) + 0.12 * st;
      if (k === 0) a += (1.45 - a) * up; /* the right arm */
      const shF = sl * 0.3 * H,
        shH = hipH + cl * 0.3 * H;
      i = capsule(
        out,
        i,
        X(shF, d),
        Y(shH),
        Z(shF, d),
        X(shF + Math.sin(a) * La, d * 1.1),
        Y(shH - Math.cos(a) * La),
        Z(shF + Math.sin(a) * La, d * 1.1),
        ra,
        colour,
        fl,
      );
    }
    for (let k = 0; k < 2; k++) {
      const d = (k ? -1 : 1) * 0.075 * H,
        l = lg[k];
      i = capsule(out, i, X(0, d), Y(hipH), Z(0, d), X(l.kf, d), Y(l.kh), Z(l.kf, d), rl * 1.15, dark, fl);
      i = capsule(out, i, X(l.kf, d), Y(l.kh), Z(l.kf, d), X(l.ff, d), Y(l.fh), Z(l.ff, d), rl, dark, fl);
    }
    return i;
  }

  g.LFR = {
    Renderer,
    followCam,
    lookCam,
    project,
    pickRay,
    figure,
    sphere,
    capsule,
    look,
    LOOKS,
    DECAL,
    MAX_PRIMS,
    MAX_DECALS,
    MAX_PARTICLES,
    PRIM_FLOATS,
    FIGURE_PRIMS,
    OUT,
    TOP,
    STEPS,
    GLSL: { march: DFS, vertex: DVS, blit: BFS, spriteVertex: PVS, sprite: PFS },
  };
})(typeof window !== 'undefined' ? window : globalThis);
