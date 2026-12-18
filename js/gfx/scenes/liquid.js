// LIQUID — real-time Navier-Stokes fluid driven by the music. Eight emitters orbit the centre, one
// per frequency band, injecting dye and force; kicks fire radial bursts, snares add swirl,
// drops detonate. Rendered with lit, glossy dye.

import { Program, RenderTarget, hdrFormat, drawFullscreen, FULLSCREEN_VS } from '../gl.js';
import { COMMON } from '../glsl.js';

const H = COMMON;

const SPLAT_FS = H + `
in vec2 vUv; out vec4 o;
uniform sampler2D uTarget;
uniform float uAspect;
uniform vec2 uPts[8];
uniform vec3 uVals[8];
uniform float uRad[8];
uniform int uN;
uniform float uRing, uRingR, uRingW;
uniform int uMode; // 0 = velocity, 1 = dye
uniform vec3 uRingCol;
void main(){
  vec3 base = texture(uTarget, vUv).xyz;
  vec2 p = vUv - 0.5; p.x *= uAspect;
  vec3 add = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    if (i >= uN) break;
    vec2 d = p - uPts[i];
    add += uVals[i] * exp(-dot(d, d) / uRad[i]);
  }
  if (uRing > 0.0) {
    float r = length(p);
    float g = exp(-pow(r - uRingR, 2.0) / uRingW);
    if (uMode == 0) add.xy += normalize(p + 1e-5) * g * uRing;
    else add += uRingCol * g * uRing;
  }
  o = vec4(base + add, 1.0);
}`;

const ADVECT_FS = H + `
in vec2 vUv; out vec4 o;
uniform sampler2D uVelocity, uSource;
uniform vec2 uTexel;
uniform float uStep, uDissipation, uCeil;
void main(){
  vec2 coord = vUv - uStep * texture(uVelocity, vUv).xy * uTexel;
  vec3 s = texture(uSource, coord).xyz * uDissipation;
  // soft ceiling: very dense dye bleeds off faster, so colours never pile up into white
  float m = max(s.r, max(s.g, s.b));
  if (uCeil > 0.0 && m > uCeil) s *= mix(1.0, uCeil / m, 0.08);
  o = vec4(s, 1.0);
}`;

const CURL_FS = H + `
in vec2 vUv; out vec4 o;
uniform sampler2D uVelocity; uniform vec2 uTexel;
void main(){
  float L = texture(uVelocity, vUv - vec2(uTexel.x, 0.0)).y;
  float R = texture(uVelocity, vUv + vec2(uTexel.x, 0.0)).y;
  float T = texture(uVelocity, vUv + vec2(0.0, uTexel.y)).x;
  float B = texture(uVelocity, vUv - vec2(0.0, uTexel.y)).x;
  o = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
}`;

const VORT_FS = H + `
in vec2 vUv; out vec4 o;
uniform sampler2D uVelocity, uCurl; uniform vec2 uTexel; uniform float uCurlAmt, uStep;
void main(){
  float L = texture(uCurl, vUv - vec2(uTexel.x, 0.0)).x;
  float R = texture(uCurl, vUv + vec2(uTexel.x, 0.0)).x;
  float T = texture(uCurl, vUv + vec2(0.0, uTexel.y)).x;
  float B = texture(uCurl, vUv - vec2(0.0, uTexel.y)).x;
  float C = texture(uCurl, vUv).x;
  vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  force /= length(force) + 1e-4;
  force *= uCurlAmt * C;
  force.y *= -1.0;
  vec2 v = texture(uVelocity, vUv).xy + force * uStep;
  o = vec4(clamp(v, -1000.0, 1000.0), 0.0, 1.0);
}`;

const DIV_FS = H + `
in vec2 vUv; out vec4 o;
uniform sampler2D uVelocity; uniform vec2 uTexel;
void main(){
  float L = texture(uVelocity, vUv - vec2(uTexel.x, 0.0)).x;
  float R = texture(uVelocity, vUv + vec2(uTexel.x, 0.0)).x;
  float T = texture(uVelocity, vUv + vec2(0.0, uTexel.y)).y;
  float B = texture(uVelocity, vUv - vec2(0.0, uTexel.y)).y;
  vec2 C = texture(uVelocity, vUv).xy;
  if (vUv.x - uTexel.x < 0.0) L = -C.x;
  if (vUv.x + uTexel.x > 1.0) R = -C.x;
  if (vUv.y + uTexel.y > 1.0) T = -C.y;
  if (vUv.y - uTexel.y < 0.0) B = -C.y;
  o = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}`;

const CLEAR_FS = H + `
in vec2 vUv; out vec4 o;
uniform sampler2D uTex; uniform float uValue;
void main(){ o = vec4(texture(uTex, vUv).xyz * uValue, 1.0); }`;

const PRESSURE_FS = H + `
in vec2 vUv; out vec4 o;
uniform sampler2D uPressure, uDivergence; uniform vec2 uTexel;
void main(){
  float L = texture(uPressure, vUv - vec2(uTexel.x, 0.0)).x;
  float R = texture(uPressure, vUv + vec2(uTexel.x, 0.0)).x;
  float T = texture(uPressure, vUv + vec2(0.0, uTexel.y)).x;
  float B = texture(uPressure, vUv - vec2(0.0, uTexel.y)).x;
  float d = texture(uDivergence, vUv).x;
  o = vec4((L + R + B + T - d) * 0.25, 0.0, 0.0, 1.0);
}`;

const GRAD_FS = H + `
in vec2 vUv; out vec4 o;
uniform sampler2D uPressure, uVelocity; uniform vec2 uTexel;
void main(){
  float L = texture(uPressure, vUv - vec2(uTexel.x, 0.0)).x;
  float R = texture(uPressure, vUv + vec2(uTexel.x, 0.0)).x;
  float T = texture(uPressure, vUv + vec2(0.0, uTexel.y)).x;
  float B = texture(uPressure, vUv - vec2(0.0, uTexel.y)).x;
  vec2 v = texture(uVelocity, vUv).xy - vec2(R - L, T - B);
  o = vec4(v, 0.0, 1.0);
}`;

const DISPLAY_FS = H + `
in vec2 vUv; out vec4 o;
uniform sampler2D uDye; uniform vec2 uTexel;
vec3 keepHue(vec3 c){ float m = max(c.r, max(c.g, c.b)); return c / (1.0 + m * 0.55); }
void main(){
  vec3 c = texture(uDye, vUv).rgb;
  // glossy shading from a smoothed density gradient
  vec2 e = uTexel * 2.5;
  float l = luma(texture(uDye, vUv - vec2(e.x, 0.0)).rgb);
  float r = luma(texture(uDye, vUv + vec2(e.x, 0.0)).rgb);
  float t = luma(texture(uDye, vUv + vec2(0.0, e.y)).rgb);
  float b = luma(texture(uDye, vUv - vec2(0.0, e.y)).rgb);
  vec3 n = normalize(vec3((l - r) * 1.6, (b - t) * 1.6, 1.0));
  vec3 L = normalize(vec3(-0.45, 0.55, 0.7));
  vec3 base = keepHue(c) * 1.55;
  float bl = luma(base);
  base = max(mix(vec3(bl), base, 1.5), 0.0); // inks stay saturated where they mix
  float dens = luma(c);
  base *= 0.3 + 0.7 * smoothstep(0.03, 0.45, dens); // thin ink falls back to the dark, filaments glow
  float diff = 0.72 + 0.4 * dot(n, L);
  float spec = pow(max(dot(reflect(-L, n), vec3(0.0, 0.0, 1.0)), 0.0), 36.0) * smoothstep(0.03, 0.35, dens);
  // thin-film sheen on the edges of the ink
  float rim = smoothstep(0.02, 0.12, dens) * (1.0 - smoothstep(0.25, 0.9, dens));
  vec3 col = base * diff + spec * mix(uPal[4], base, 0.35) * 0.45 + rim * pal(dens * 3.0 + uTime * 0.05) * 0.08;
  vec2 p = vUv - 0.5; p.x *= uRes.x / uRes.y;
  float vig = 1.0 - smoothstep(0.0, 1.1, length(p));
  col += uPal[0] * 0.8 + mix(uPal[0], uPal[1], 0.25) * 0.35 * vig;
  o = vec4(col, 1.0);
}`;

export class LiquidScene {
  constructor(gl, shared) {
    this.gl = gl;
    this.name = 'LIQUID';
    this.quality = shared.quality;
    this.fmt = hdrFormat(gl);
    this.fmtRG = hdrFormat(gl, 2);
    this.fmtR = hdrFormat(gl, 1);
    this.p = {
      splat: new Program(gl, FULLSCREEN_VS, SPLAT_FS, 'liquid:splat'),
      advect: new Program(gl, FULLSCREEN_VS, ADVECT_FS, 'liquid:advect'),
      curl: new Program(gl, FULLSCREEN_VS, CURL_FS, 'liquid:curl'),
      vort: new Program(gl, FULLSCREEN_VS, VORT_FS, 'liquid:vort'),
      div: new Program(gl, FULLSCREEN_VS, DIV_FS, 'liquid:div'),
      clear: new Program(gl, FULLSCREEN_VS, CLEAR_FS, 'liquid:clear'),
      pressure: new Program(gl, FULLSCREEN_VS, PRESSURE_FS, 'liquid:pressure'),
      grad: new Program(gl, FULLSCREEN_VS, GRAD_FS, 'liquid:grad'),
      display: new Program(gl, FULLSCREEN_VS, DISPLAY_FS, 'liquid:display'),
    };
    this.rot = 0;
    this.pts = new Float32Array(16); this.vals = new Float32Array(24); this.rads = new Float32Array(8);
    this.dir = 1;
    this.emitR = 0.26;
    this.aspect = 1;
  }

  makeTargets(w, h) {
    const gl = this.gl;
    const simShort = this.quality === 'low' ? 96 : this.quality === 'high' ? 192 : 144;
    const dyeShort = this.quality === 'low' ? 360 : this.quality === 'high' ? 900 : 640;
    const ar = w / h;
    const sw = ar >= 1 ? Math.round(simShort * ar) : simShort, sh = ar >= 1 ? simShort : Math.round(simShort / ar);
    const dw = ar >= 1 ? Math.round(dyeShort * ar) : dyeShort, dh = ar >= 1 ? dyeShort : Math.round(dyeShort / ar);
    const pair = (W, Hh, f) => [new RenderTarget(gl, W, Hh, f), new RenderTarget(gl, W, Hh, f)];
    this.dispose(true);
    this.vel = pair(sw, sh, this.fmtRG);
    this.dye = pair(dw, dh, this.fmt);
    this.pres = pair(sw, sh, this.fmtR);
    this.divT = new RenderTarget(gl, sw, sh, this.fmtR);
    this.curlT = new RenderTarget(gl, sw, sh, this.fmtR);
    for (const t of [...this.vel, ...this.dye, ...this.pres]) t.clear(0, 0, 0, 1);
    this.simW = sw; this.simH = sh; this.key = `${w}x${h}:${this.quality}`;
  }

  setQuality(q) { this.quality = q; this.key = null; }

  onCut(rnd, big) {
    this.dir = rnd() < 0.5 ? -1 : 1;
    this.emitR = big ? 0.18 : 0.2 + rnd() * 0.14;
    this.rot += rnd() * Math.PI;
  }

  _pass(prog, target, uniforms) {
    target.bind();
    prog.use().set(uniforms);
    drawFullscreen(this.gl);
  }

  render(target, f, U) {
    const gl = this.gl;
    const key = `${target.w}x${target.h}:${this.quality}`;
    if (this.key !== key) this.makeTargets(target.w, target.h);
    gl.disable(gl.BLEND);
    const dt = Math.min(f.dt, 0.033);
    const aspect = target.w / target.h;
    const texel = [1 / this.simW, 1 / this.simH];
    const step = dt * 60; // velocities in sim-texels per frame@60

    // --- emitters
    this.rot += dt * (0.25 + f.energy * 0.8 + f.tension * 2.5) * this.dir;
    const bands = 8;
    let n = 0;
    const sp = f.spectrumFast;
    for (let i = 0; i < bands; i++) {
      let e = 0;
      const a0 = Math.floor((i / bands) * 200), a1 = Math.floor(((i + 1) / bands) * 200);
      for (let k = a0; k < a1; k++) e += sp[k];
      e /= (a1 - a0);
      e = Math.pow(Math.max(0, e - 0.08) / 0.92, 1.6);
      const eb = 0.12 + e;
      const ang = this.rot + (i / bands) * Math.PI * 2;
      const r = this.emitR * (1 - f.tension * 0.5);
      const x = Math.cos(ang) * r, y = Math.sin(ang) * r;
      const tx = -Math.sin(ang) * this.dir, ty = Math.cos(ang) * this.dir;
      this.pts[n * 2] = x; this.pts[n * 2 + 1] = y;
      const force = eb * (22 + f.intensity * 30);
      this.vals[n * 3] = (tx * 0.8 + Math.cos(ang) * 0.35) * force;
      this.vals[n * 3 + 1] = (ty * 0.8 + Math.sin(ang) * 0.35) * force;
      this.vals[n * 3 + 2] = 0;
      this.rads[n] = 0.0009 + e * 0.0016;
      n++;
    }
    const ringV = f.kick * 14 * (0.4 + f.intensity) + (f.dropHit ? 40 : 0);
    this._pass(this.p.splat, this.vel[1], {
      uTarget: this.vel[0].tex, uAspect: aspect, uPts: this.pts, uVals: this.vals, uRad: this.rads, uN: n,
      uRing: f.kickHit || f.dropHit ? ringV : 0, uRingR: f.dropHit ? 0.05 : 0.07, uRingW: 0.004, uMode: 0, uRingCol: [0, 0, 0],
    });
    this.vel.reverse();
    // dye
    const P = U.uPal;
    for (let i = 0; i < n; i++) {
      // inks come from the three palette colours only: mixing in the near-white highlight is what
      // made dense ink turn milky
      const t = (i / bands) * 3;
      const ci = 1 + (Math.floor(t) % 3), cj = 1 + ((Math.floor(t) + 1) % 3), fr = t % 1;
      const e = Math.hypot(this.vals[i * 3], this.vals[i * 3 + 1]) / (22 + f.intensity * 30);
      const g = (e * 0.06 + e * e * 0.05) * (0.75 + f.intensity * 0.25) * dt * 60;
      for (let c = 0; c < 3; c++) this.vals[i * 3 + c] = (P[ci * 3 + c] * (1 - fr) + P[cj * 3 + c] * fr) * g;
      this.rads[i] *= 1.4;
    }
    const ringCol = [P[12] * 0.5 + P[9] * 0.5, P[13] * 0.5 + P[10] * 0.5, P[14] * 0.5 + P[11] * 0.5];
    this._pass(this.p.splat, this.dye[1], {
      uTarget: this.dye[0].tex, uAspect: aspect, uPts: this.pts, uVals: this.vals, uRad: this.rads, uN: n,
      uRing: f.kickHit || f.dropHit ? (f.dropHit ? 0.7 : 0.12 * f.intensity) : 0, uRingR: 0.06, uRingW: 0.002, uMode: 1, uRingCol: ringCol,
    });
    this.dye.reverse();

    // --- simulation
    this._pass(this.p.curl, this.curlT, { uVelocity: this.vel[0].tex, uTexel: texel });
    this._pass(this.p.vort, this.vel[1], { uVelocity: this.vel[0].tex, uCurl: this.curlT.tex, uTexel: texel, uCurlAmt: 9 + f.snare * 14 + f.high * 6, uStep: dt });
    this.vel.reverse();
    this._pass(this.p.div, this.divT, { uVelocity: this.vel[0].tex, uTexel: texel });
    this._pass(this.p.clear, this.pres[1], { uTex: this.pres[0].tex, uValue: 0.8 });
    this.pres.reverse();
    const iters = this.quality === 'low' ? 12 : 20;
    for (let i = 0; i < iters; i++) {
      this._pass(this.p.pressure, this.pres[1], { uPressure: this.pres[0].tex, uDivergence: this.divT.tex, uTexel: texel });
      this.pres.reverse();
    }
    this._pass(this.p.grad, this.vel[1], { uPressure: this.pres[0].tex, uVelocity: this.vel[0].tex, uTexel: texel });
    this.vel.reverse();
    this._pass(this.p.advect, this.vel[1], { uVelocity: this.vel[0].tex, uSource: this.vel[0].tex, uTexel: texel, uStep: step, uDissipation: Math.exp(-dt * 0.35), uCeil: 0 });
    this.vel.reverse();
    this._pass(this.p.advect, this.dye[1], { uVelocity: this.vel[0].tex, uSource: this.dye[0].tex, uTexel: texel, uStep: step, uDissipation: Math.exp(-dt * (0.55 + f.intensity * 0.6)), uCeil: 1.4 });
    this.dye.reverse();

    // --- display
    target.bind();
    this.p.display.use().set(U).set({ uDye: this.dye[0].tex, uTexel: [1 / this.dye[0].w, 1 / this.dye[0].h] });
    drawFullscreen(gl);
  }

  dispose(keepPrograms = false) {
    for (const t of [...(this.vel || []), ...(this.dye || []), ...(this.pres || []), this.divT, this.curlT]) if (t) t.dispose();
    if (!keepPrograms) for (const k in this.p) this.p[k].dispose();
  }
}
