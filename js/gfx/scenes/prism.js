// PRISM — feedback kaleidoscope (the MilkDrop lineage, rebuilt in HDR). Each frame the previous
// frame is zoomed, rotated and warped by the bass, then the live oscilloscope and spectrum are drawn
// on top; the result is folded through a kaleidoscope whose symmetry changes on cuts.

import { Program, RenderTarget, hdrFormat, drawFullscreen, FULLSCREEN_VS } from '../gl.js';
import { COMMON, NOISE } from '../glsl.js';

const FEEDBACK_FS = COMMON + NOISE + `
in vec2 vUv; out vec4 o;
uniform sampler2D uPrev;
uniform float uZoom, uRotF, uDecay, uHue, uWarpAmt, uWaveR;
vec3 hueShift(vec3 c, float a){
  const vec3 k = vec3(0.57735);
  float ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}
void main(){
  float ar = uRes.x / uRes.y;
  vec2 p = (vUv - 0.5) * vec2(ar, 1.0);
  float r = length(p);
  // per-pixel warp (MilkDrop-style motion field)
  vec2 q = p;
  q = rot(uRotF * (0.6 + 0.4 * sin(r * 6.0 - uTime))) * q;
  q /= uZoom + 0.02 * sin(r * 10.0 - uTime * 2.0) * uWarpAmt;
  q += uWarpAmt * 0.006 * vec2(sin(q.y * 9.0 + uTime * 1.3), cos(q.x * 11.0 - uTime * 1.1));
  vec2 suv = q / vec2(ar, 1.0) + 0.5;
  vec3 prev = texture(uPrev, suv).rgb;
  prev = max(hueShift(prev, uHue) * uDecay - 0.004, 0.0);
  vec3 col = prev;
  // oscilloscope ring
  float a = atan(p.y, p.x);
  float wx = fract(a / TAU + 0.5);
  float w = wave(wx) * (0.05 + uMid * 0.06);
  float R = uWaveR + w;
  float d = abs(r - R);
  vec3 wc = neon(wx + uTime * 0.05);
  col += wc * exp(-d * uRes.y * 0.7) * (0.12 + uEnergy * 0.28);
  // spectrum dots on a second ring
  float sx = abs(fract(a / TAU + 0.25) * 2.0 - 1.0);
  float s = specFast(0.02 + sx * 0.7);
  float R2 = uWaveR * 0.55 + s * 0.12;
  col += neon(sx * 0.5 + 0.5) * exp(-abs(r - R2) * uRes.y * 0.5) * s * 0.3;
  // kick flash core
  col += uPal[4] * exp(-r * 40.0) * uKick * uKick * 0.6;
  // keep hue when the feedback piles up instead of clipping to white
  float mx = max(col.r, max(col.g, col.b));
  col *= min(1.0, 2.2 / max(mx, 1e-3));
  o = vec4(col, 1.0);
}`;

const DISPLAY_FS = COMMON + `
in vec2 vUv; out vec4 o;
uniform sampler2D uFeed;
uniform float uSeg, uKRot;
void main(){
  float ar = uRes.x / uRes.y;
  vec2 p = (vUv - 0.5) * vec2(ar, 1.0);
  p = rot(uKRot) * p;
  float r = length(p);
  float a = atan(p.y, p.x);
  float seg = TAU / uSeg;
  a = mod(a, seg);
  a = abs(a - seg * 0.5);
  vec2 k = vec2(cos(a), sin(a)) * r;
  vec2 uv = k / vec2(ar, 1.0) + 0.5;
  vec3 col = texture(uFeed, uv).rgb;
  col += uPal[0] * 0.3;
  o = vec4(col, 1.0);
}`;

export class PrismScene {
  constructor(gl) {
    this.gl = gl;
    this.name = 'PRISM';
    this.fb = new Program(gl, FULLSCREEN_VS, FEEDBACK_FS, 'prism:feedback');
    this.disp = new Program(gl, FULLSCREEN_VS, DISPLAY_FS, 'prism:display');
    this.fmt = hdrFormat(gl);
    this.seg = 6;
    this.krot = 0; this.krotVel = 0.05;
    this.rotDir = 1;
    this.a = null;
  }
  onCut(rnd, big) {
    this.seg = [4, 6, 6, 8, 10, 12][Math.floor(rnd() * 6)];
    this.rotDir = rnd() < 0.5 ? -1 : 1;
    this.krotVel = (rnd() - 0.5) * (big ? 0.8 : 0.3);
  }
  render(target, f, U) {
    const gl = this.gl;
    if (!this.a || this.a.w !== target.w || this.a.h !== target.h) {
      if (this.a) { this.a.dispose(); this.b.dispose(); }
      this.a = new RenderTarget(gl, target.w, target.h, this.fmt);
      this.b = new RenderTarget(gl, target.w, target.h, this.fmt);
      this.a.clear(0, 0, 0, 1); this.b.clear(0, 0, 0, 1);
    }
    const dt = Math.min(f.dt, 0.05);
    const k = dt * 60;
    this.krot += dt * (this.krotVel + f.tension * 0.6);
    gl.disable(gl.BLEND);
    this.b.bind();
    this.fb.use().set(U).set({
      uPrev: this.a.tex,
      // longer memory + stronger zoom: the rings stream outward and fill the frame like a tunnel
      uZoom: 1 + (0.014 + f.bass * 0.02 + f.kick * 0.03 + f.drop * 0.09 - f.tension * 0.018) * k,
      uRotF: (0.002 + f.mid * 0.004 + f.tension * 0.02) * this.rotDir * k,
      uDecay: Math.pow(0.972 - f.high * 0.01 + f.tension * 0.012, k),
      uHue: (0.004 + f.snare * 0.03) * k,
      uWarpAmt: 0.5 + f.bass * 2.0,
      uWaveR: 0.22 + f.bass * 0.04,
    });
    drawFullscreen(gl);
    const t = this.a; this.a = this.b; this.b = t;
    target.bind();
    this.disp.use().set(U).set({ uFeed: this.a.tex, uSeg: this.seg, uKRot: this.krot });
    drawFullscreen(gl);
  }
  dispose() {
    this.fb.dispose(); this.disp.dispose();
    if (this.a) { this.a.dispose(); this.b.dispose(); }
  }
}
