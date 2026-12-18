// HDR post-processing: transitions, feedback trails, mip-chain bloom, and the final "edit" pass
// (shake, zoom punch, chromatic aberration, glitch, flash, grain, vignette, filmic tonemapping)
// with the lyric layer composited inside the same camera so text glows and moves with the cut.

import { Program, RenderTarget, hdrFormat, drawFullscreen, FULLSCREEN_VS, createTexture } from './gl.js';
import { HEADER, UTIL } from './glsl.js';

const COPY_FS = HEADER + `
in vec2 vUv; out vec4 o;
uniform sampler2D uTex;
void main(){ o = texture(uTex, vUv); }`;

const TRANSITION_FS = HEADER + UTIL + `
in vec2 vUv; out vec4 o;
uniform sampler2D uA; // incoming
uniform sampler2D uB; // outgoing
uniform float uP;
uniform int uType;
uniform float uSeed;
uniform vec2 uRes;
uniform vec3 uTint;
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
void main(){
  vec2 uv = vUv;
  float p = clamp(uP, 0.0, 1.0);
  float e = p * p * (3.0 - 2.0 * p);
  float mid = sin(p * PI);
  vec3 col;
  if (uType == 1) { // zoom-through: punch into the outgoing scene, land on the incoming one as it settles back
    vec2 c = (uv - 0.5);
    vec3 accA = vec3(0.0), accB = vec3(0.0);
    float blur = 0.04 + mid * 0.22;
    for (int i = 0; i < 10; i++) {
      float k = float(i) / 9.0;
      float sb = 1.0 / (1.0 + e * 1.4) * (1.0 - blur * k);
      float sa = (0.4 + 0.6 * e) * (1.0 - blur * k);
      accB += texture(uB, 0.5 + c * sb).rgb;
      accA += texture(uA, 0.5 + c * sa).rgb;
    }
    accA /= 10.0; accB /= 10.0;
    float m = smoothstep(0.35, 0.65, p);
    col = mix(accB, accA, m);
    // light streaks, not a flat white wash: lift what is already bright and add a soft tinted core
    float r = length(c * vec2(uRes.x / uRes.y, 1.0));
    col *= 1.0 + mid * 0.55;
    col += uTint * mid * 0.22 * exp(-r * 4.0);
  } else if (uType == 2) { // glitch slices with RGB tearing
    float rows = 18.0 + floor(hash11(uSeed) * 18.0);
    float row = floor(uv.y * rows);
    float stp = floor(uSeed + p * 11.0);
    float r = hash12(vec2(row, stp));
    float r2 = hash12(vec2(row * 1.7 + 3.1, stp));
    float amp = mid * (0.03 + 0.12 * r2 * r2);
    vec2 off = vec2((r - 0.5) * amp, 0.0);
    float useA = step(r, e * 1.15 - 0.05);
    vec2 ca = vec2(mid * 0.012 * (r2 - 0.5), 0.0);
    vec3 A = vec3(texture(uA, uv + off + ca).r, texture(uA, uv + off).g, texture(uA, uv + off - ca).b);
    vec3 B = vec3(texture(uB, uv - off - ca).r, texture(uB, uv - off).g, texture(uB, uv - off + ca).b);
    col = mix(B, A, useA);
    // a few rows flare in the palette tint as they swap
    col += uTint * step(0.92, r2) * mid * 0.35;
  } else if (uType == 3) { // organic ink dissolve with a luminous palette edge
    vec2 q = uv * vec2(uRes.x / uRes.y, 1.0) * 3.0 + uSeed;
    float n = vnoise(q) * 0.5 + vnoise(q * 2.13 + 7.7) * 0.3 + vnoise(q * 4.7 - 3.1) * 0.2;
    float lum = n * 0.75 + 0.25 * (1.0 - length(uv - 0.5) * 1.4);
    float m = smoothstep(lum - 0.035, lum + 0.035, e * 1.2 - 0.1);
    vec3 A = texture(uA, uv).rgb, B = texture(uB, uv).rgb;
    float edge = 1.0 - abs(m * 2.0 - 1.0);
    col = mix(B, A, m) + edge * edge * uTint * 1.6 * mid;
  } else { // light crossfade: the incoming scene's highlights arrive first, no grey mid-mix
    vec3 A = texture(uA, uv).rgb, B = texture(uB, uv).rgb;
    float la = luma(A);
    float t0 = 0.5 * (1.0 - la / (1.0 + la));
    float m = smoothstep(t0, t0 + 0.5, e);
    float mb = 1.0 - smoothstep(0.0, 0.85, e);
    col = A * m + B * mb * (1.0 - m * 0.5);
  }
  o = vec4(col, 1.0);
}`;

const TRAIL_FS = HEADER + UTIL + `
in vec2 vUv; out vec4 o;
uniform sampler2D uCur, uPrev;
uniform float uAmt, uZoom, uRot;
uniform vec2 uRes;
void main(){
  vec2 c = vUv - 0.5;
  c.x *= uRes.x / uRes.y;
  c = rot(uRot) * c / uZoom;
  c.x /= uRes.x / uRes.y;
  vec3 prev = texture(uPrev, c + 0.5).rgb;
  vec3 cur = texture(uCur, vUv).rgb;
  o = vec4(max(cur, prev * uAmt) + cur * 0.0, 1.0);
}`;

const BLOOM_DOWN_FS = HEADER + `
in vec2 vUv; out vec4 o;
uniform sampler2D uTex;
uniform sampler2D uLyric;
uniform vec2 uTexel;
uniform int uFirst;
uniform float uThreshold, uKnee, uLyricBloom;
vec3 prefilter(vec3 c){
  float br = max(c.r, max(c.g, c.b));
  float rq = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  rq = (rq * rq) / (4.0 * uKnee + 1e-4);
  float w = max(rq, br - uThreshold) / max(br, 1e-4);
  return c * w;
}
vec3 s(vec2 uv){ return texture(uTex, uv).rgb; }
void main(){
  vec2 t = uTexel;
  vec3 a = s(vUv + t * vec2(-2, 2)), b = s(vUv + t * vec2(0, 2)), c = s(vUv + t * vec2(2, 2));
  vec3 d = s(vUv + t * vec2(-2, 0)), e = s(vUv), f = s(vUv + t * vec2(2, 0));
  vec3 g = s(vUv + t * vec2(-2, -2)), h = s(vUv + t * vec2(0, -2)), i = s(vUv + t * vec2(2, -2));
  vec3 j = s(vUv + t * vec2(-1, 1)), k = s(vUv + t * vec2(1, 1));
  vec3 l = s(vUv + t * vec2(-1, -1)), m = s(vUv + t * vec2(1, -1));
  vec3 col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  if (uFirst == 1) {
    vec4 L = texture(uLyric, vec2(vUv.x, 1.0 - vUv.y));
    col += L.rgb * uLyricBloom;
    col = prefilter(col);
    col = min(col, vec3(64.0));
  }
  o = vec4(col, 1.0);
}`;

const BLOOM_UP_FS = HEADER + `
in vec2 vUv; out vec4 o;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uRadius, uWeight;
void main(){
  vec2 t = uTexel * uRadius;
  vec3 c = texture(uTex, vUv).rgb * 4.0;
  c += (texture(uTex, vUv + vec2(-t.x, 0.0)).rgb + texture(uTex, vUv + vec2(t.x, 0.0)).rgb + texture(uTex, vUv + vec2(0.0, t.y)).rgb + texture(uTex, vUv + vec2(0.0, -t.y)).rgb) * 2.0;
  c += texture(uTex, vUv + vec2(-t.x, -t.y)).rgb + texture(uTex, vUv + vec2(t.x, -t.y)).rgb + texture(uTex, vUv + vec2(-t.x, t.y)).rgb + texture(uTex, vUv + vec2(t.x, t.y)).rgb;
  o = vec4(c / 16.0 * uWeight, 1.0);
}`;

const FINAL_FS = HEADER + UTIL + `
in vec2 vUv; out vec4 o;
uniform sampler2D uBase, uBloom, uLyric;
uniform vec2 uRes;
uniform float uTime;
uniform float uBloomAmt, uExposure;
uniform vec2 uShake;
uniform float uZoom, uRoll;
uniform float uCA, uGrain, uVignette, uGlitch, uSeed;
uniform vec3 uFlash;
uniform float uInvert, uDesat, uBars;
uniform float uLyricOn, uLyricSplit, uLyricGlow, uLyricScrim;
uniform vec3 uLyricGlowColor;
uniform vec2 uLyricShake;
uniform float uLyricZoom;
uniform vec2 uLyricPanel; // x: left gradient bed (karaoke), y: bottom bed (subtitle line)

vec3 aces(vec3 x){
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec2 camera(vec2 uv, float zoom, vec2 shake){
  vec2 c = uv - 0.5;
  float ar = uRes.x / uRes.y;
  c.x *= ar;
  c = rot(uRoll) * c;
  c /= zoom;
  c.x /= ar;
  return c + 0.5 + shake;
}

void main(){
  vec2 uv = vUv;
  // glitch: horizontal block displacement
  if (uGlitch > 0.001) {
    float row = floor(uv.y * 38.0 + floor(uTime * 24.0) * 7.0);
    float r = hash12(vec2(row, floor(uTime * 30.0) + uSeed));
    if (r < uGlitch * 0.55) uv.x += (hash11(row + uSeed) - 0.5) * 0.18 * uGlitch;
  }
  vec2 suv = camera(uv, uZoom, uShake);
  vec2 dir = (suv - 0.5);
  float ca = uCA * (0.35 + dot(dir, dir) * 3.0);
  vec3 col;
  col.r = texture(uBase, suv - dir * ca).r;
  col.g = texture(uBase, suv).g;
  col.b = texture(uBase, suv + dir * ca).b;
  vec3 bloom;
  bloom.r = texture(uBloom, suv - dir * ca * 1.5).r;
  bloom.g = texture(uBloom, suv).g;
  bloom.b = texture(uBloom, suv + dir * ca * 1.5).b;
  col += bloom * uBloomAmt;

  // lyric layer (canvas is top-down). The scrim, contact shadow and glow live in HDR so they sit in
  // the light of the scene; the glyphs themselves are composited after tone mapping, in display
  // space, so their opacity is exactly what the layout asked for and white stays pure white.
  vec4 L = vec4(0.0);
  vec3 split = vec3(0.0);
  // reading styles also get a soft graded bed, like the side/bottom gradients of a lyric video
  col *= 1.0 - uLyricPanel.x * smoothstep(0.72, 0.0, vUv.x) - uLyricPanel.y * smoothstep(0.32, 0.0, vUv.y);
  if (uLyricOn > 0.5) {
    vec2 luv = camera(uv, uLyricZoom, uLyricShake);
    luv.y = 1.0 - luv.y;
    float scrim = textureLod(uLyric, luv, 5.0).a;
    float shadow = textureLod(uLyric, luv + vec2(0.0, 0.005), 2.5).a;
    float bgL = luma(col);
    float sAmt = uLyricScrim * (0.7 + 0.6 * smoothstep(0.2, 1.4, bgL));
    col *= (1.0 - clamp(scrim * sAmt, 0.0, 0.88)) * (1.0 - clamp(shadow * 0.6, 0.0, 0.65));
    vec4 H1 = textureLod(uLyric, luv, 3.0);
    float H2 = textureLod(uLyric, luv, 5.5).a;
    col += (H1.rgb * 0.32 + H2 * 0.5 * uLyricGlowColor) * uLyricGlow;
    vec2 sp = vec2(uLyricSplit, 0.0);
    L = texture(uLyric, luv); // premultiplied, display-referred
    split = vec3(texture(uLyric, luv - sp).a, L.a, texture(uLyric, luv + sp).a);
  }

  col *= uExposure;
  col = aces(col);
  col = pow(col, vec3(1.0 / 2.2));
  col = col * (1.0 - L.a) + L.rgb;
  col += max(split - vec3(L.a), 0.0) * vec3(1.0, 0.25, 1.0) * 0.9 * step(0.0005, uLyricSplit);
  // flash is an overlay in display space (like a white frame in an edit), so it clears cleanly
  float fa = clamp(max(uFlash.r, max(uFlash.g, uFlash.b)), 0.0, 1.0);
  col = mix(col, uFlash / max(fa, 1e-4), fa);
  float l = luma(col);
  col = mix(col, vec3(l), uDesat);
  col = mix(col, 1.0 - col, uInvert);
  // vignette
  vec2 q = vUv - 0.5;
  col *= 1.0 - uVignette * smoothstep(0.25, 0.95, length(q * vec2(uRes.x / uRes.y, 1.0)) * 0.9);
  // grain + dither
  float n = hash12(vUv * uRes + fract(uTime * 13.7) * 311.0) - 0.5;
  col += n * uGrain * (0.6 + 0.4 * (1.0 - l));
  col += (hash12(vUv * uRes + 17.0) - 0.5) / 255.0;
  // letterbox
  if (uBars > 0.0) { float b = uBars * 0.5; if (vUv.y < b || vUv.y > 1.0 - b) col = vec3(0.0); }
  o = vec4(col, 1.0);
}`;

export class PostFX {
  constructor(gl) {
    this.gl = gl;
    const hdr = hdrFormat(gl);
    this.hdr = hdr;
    this.sceneA = new RenderTarget(gl, 4, 4, hdr);
    this.sceneB = new RenderTarget(gl, 4, 4, hdr);
    this.mixT = new RenderTarget(gl, 4, 4, hdr);
    this.trailA = new RenderTarget(gl, 4, 4, hdr);
    this.trailB = new RenderTarget(gl, 4, 4, hdr);
    this.mips = [];
    for (let i = 0; i < 7; i++) this.mips.push(new RenderTarget(gl, 4, 4, hdr));
    this.copy = new Program(gl, FULLSCREEN_VS, COPY_FS, 'copy');
    this.transition = new Program(gl, FULLSCREEN_VS, TRANSITION_FS, 'transition');
    this.trail = new Program(gl, FULLSCREEN_VS, TRAIL_FS, 'trail');
    this.down = new Program(gl, FULLSCREEN_VS, BLOOM_DOWN_FS, 'bloomDown');
    this.up = new Program(gl, FULLSCREEN_VS, BLOOM_UP_FS, 'bloomUp');
    this.final = new Program(gl, FULLSCREEN_VS, FINAL_FS, 'final');
    this.blank = createTexture(gl, 1, 1, { data: new Uint8Array(4) });
    this.trailOn = false;
  }

  resize(w, h) {
    this.w = w; this.h = h;
    this.sceneA.resize(w, h); this.sceneB.resize(w, h); this.mixT.resize(w, h);
    this.trailA.resize(w, h); this.trailB.resize(w, h);
    let mw = w, mh = h;
    for (const m of this.mips) { mw = Math.max(1, mw >> 1); mh = Math.max(1, mh >> 1); m.resize(mw, mh); }
  }

  mixTransition(type, p, seed, tint) {
    const gl = this.gl;
    this.mixT.bind();
    this.transition.use().set({ uA: this.sceneA.tex, uB: this.sceneB.tex, uP: p, uType: type, uSeed: seed, uRes: [this.w, this.h], uTint: tint || [0.6, 0.8, 1.0] });
    drawFullscreen(gl);
    return this.mixT;
  }

  applyTrail(src, amt, zoom, rotA) {
    if (amt <= 0.001) { this.trailOn = false; return src; }
    const gl = this.gl;
    if (!this.trailOn) { // seed history
      this.trailA.bind(); this.copy.use().set({ uTex: src.tex }); drawFullscreen(gl);
      this.trailOn = true;
    }
    this.trailB.bind();
    this.trail.use().set({ uCur: src.tex, uPrev: this.trailA.tex, uAmt: amt, uZoom: zoom, uRot: rotA, uRes: [this.w, this.h] });
    drawFullscreen(gl);
    const t = this.trailA; this.trailA = this.trailB; this.trailB = t;
    return this.trailA;
  }

  bloom(src, lyricTex, lyricBloom, threshold) {
    const gl = this.gl;
    gl.disable(gl.BLEND);
    let prev = src;
    const levels = this.mips.length;
    for (let i = 0; i < levels; i++) {
      const m = this.mips[i];
      m.bind();
      this.down.use().set({
        uTex: prev.tex, uLyric: lyricTex || this.blank, uTexel: [1 / prev.w, 1 / prev.h], uFirst: i === 0 ? 1 : 0,
        uThreshold: threshold, uKnee: 0.6, uLyricBloom: lyricTex ? lyricBloom : 0,
      });
      drawFullscreen(gl);
      prev = m;
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = levels - 1; i > 0; i--) {
      const lo = this.mips[i], hi = this.mips[i - 1];
      hi.bind();
      this.up.use().set({ uTex: lo.tex, uTexel: [1 / lo.w, 1 / lo.h], uRadius: 1.0, uWeight: 1.0 });
      drawFullscreen(gl);
    }
    gl.disable(gl.BLEND);
    return this.mips[0];
  }

  present(base, bloom, outW, outH, u) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, outW, outH);
    this.final.use().set(u).set({ uBase: base.tex, uBloom: bloom.tex, uRes: [outW, outH] });
    drawFullscreen(gl);
  }
}
