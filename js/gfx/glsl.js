// Shared GLSL chunks.

export const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

// Every scene receives the same "song state" uniforms.
export const AUDIO = `
uniform float uTime;
uniform float uDt;
uniform vec2  uRes;
uniform float uBass, uMid, uHigh, uEnergy, uLoud;
uniform float uKick, uSnare, uHat;
uniform float uBeat, uBar, uBeatPulse, uBarPulse;
uniform float uDrop, uTension, uIntensity, uBright;
uniform float uFx;
uniform vec3  uPal[5];
uniform sampler2D uSpec;   // R = smooth spectrum, G = fast spectrum; x = log freq, y = history ring
uniform float uSpecV;      // v coordinate of the newest row
uniform float uSpecRows;
uniform float uSpecScroll; // fractional progress toward the next row (smooth scrolling)
uniform sampler2D uWave;   // R = waveform (-1..1) in x

float spec(float x){ return texture(uSpec, vec2(clamp(x,0.0,1.0), uSpecV)).r; }
float specFast(float x){ return texture(uSpec, vec2(clamp(x,0.0,1.0), uSpecV)).g; }
// age 0 = now, 1 = oldest row in the history ring
float specHist(float x, float age){
  float v = uSpecV - (age * (uSpecRows - 1.0) + uSpecScroll) / uSpecRows;
  return texture(uSpec, vec2(clamp(x,0.0,1.0), v)).r;
}
float wave(float x){ return texture(uWave, vec2(x, 0.5)).r; }

vec3 pal(float t){
  t = fract(t) * 4.0;
  vec3 a = uPal[1], b = uPal[2], c = uPal[3], d = uPal[4];
  if (t < 1.0) return mix(a, b, smoothstep(0.0,1.0,t));
  if (t < 2.0) return mix(b, c, smoothstep(0.0,1.0,t-1.0));
  if (t < 3.0) return mix(c, d, smoothstep(0.0,1.0,t-2.0));
  return mix(d, a, smoothstep(0.0,1.0,t-3.0));
}
// saturated cycle through the three palette colours only (the near-white highlight is kept for peaks)
vec3 neon(float t){
  t = fract(t) * 3.0;
  vec3 c = t < 1.0 ? mix(uPal[1], uPal[2], smoothstep(0.0, 1.0, t))
         : t < 2.0 ? mix(uPal[2], uPal[3], smoothstep(0.0, 1.0, t - 1.0))
         : mix(uPal[3], uPal[1], smoothstep(0.0, 1.0, t - 2.0));
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return max(mix(vec3(l), c, 1.3), 0.0);
}
// non-cyclic ramp bg -> primary -> secondary -> accent -> highlight
vec3 ramp(float t){
  t = clamp(t, 0.0, 1.0) * 4.0;
  if (t < 1.0) return mix(uPal[0], uPal[1], t);
  if (t < 2.0) return mix(uPal[1], uPal[2], t-1.0);
  if (t < 3.0) return mix(uPal[2], uPal[3], t-2.0);
  return mix(uPal[3], uPal[4], t-3.0);
}
`;

export const UTIL = `
#define PI 3.14159265359
#define TAU 6.28318530718
float hash11(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx+33.33); return fract((p3.xx+p3.yz)*p3.zy); }
vec3 hash33(vec3 p3){ p3 = fract(p3 * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yxz+33.33); return fract((p3.xxy + p3.yxx)*p3.zyx); }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

// Ashima simplex noise (MIT) + curl.
export const NOISE = `
vec4 permute4(vec4 x){ return mod(((x*34.0)+1.0)*x, 289.0); }
vec4 taylorInvSqrt(vec4 r){ return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i  = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod(i, 289.0);
  vec4 p = permute4(permute4(permute4(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 1.0/7.0;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0)*2.0 + 1.0;
  vec4 s1 = floor(b1)*2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2, p2), dot(p3,p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}
vec3 snoise3(vec3 p){
  return vec3(snoise(p), snoise(p + vec3(31.416, -47.853, 12.793)), snoise(p + vec3(-233.145, -113.408, -185.31)));
}
vec3 curlNoise(vec3 p){
  const float e = 0.1;
  vec3 dx = vec3(e, 0.0, 0.0), dy = vec3(0.0, e, 0.0), dz = vec3(0.0, 0.0, e);
  vec3 px0 = snoise3(p - dx), px1 = snoise3(p + dx);
  vec3 py0 = snoise3(p - dy), py1 = snoise3(p + dy);
  vec3 pz0 = snoise3(p - dz), pz1 = snoise3(p + dz);
  float x = py1.z - py0.z - pz1.y + pz0.y;
  float y = pz1.x - pz0.x - px1.z + px0.z;
  float z = px1.y - px0.y - py1.x + py0.x;
  return vec3(x, y, z) / (2.0 * e);
}
float fbm(vec3 p){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++){ s += a * snoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s;
}
`;

export const COMMON = HEADER + UTIL + AUDIO;
