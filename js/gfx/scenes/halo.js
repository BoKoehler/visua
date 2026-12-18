// HALO — the definitive radial spectrum. Layered echo rings drawn from spectrum history (no fake
// smoothing: each ring is the song a few frames ago), crisp SDF capsule bars, album art core with
// bass breathing, warp-speed dust, god-rays and drop shockwaves.

import { Program, drawFullscreen, FULLSCREEN_VS, createTexture } from '../gl.js';
import { COMMON, NOISE } from '../glsl.js';

const FS = COMMON + NOISE + `
in vec2 vUv; out vec4 o;
uniform sampler2D uArt;
uniform float uHasArt, uSpin, uWarp, uVariant, uShock, uRingScale, uArtSpin;

float smoothSpec(float x, float age){
  float s = 0.0;
  s += specHist(x - 0.012, age) * 0.2;
  s += specHist(x, age) * 0.6;
  s += specHist(x + 0.012, age) * 0.2;
  return s;
}

void main(){
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  float zoom = 1.0 + uKick * 0.035 * uFx + uDrop * 0.12 - uTension * 0.08;
  uv /= zoom * uRingScale;
  float r = length(uv);
  float ang = atan(uv.x, -uv.y) + uSpin;
  ang = mod(ang + PI, TAU) - PI;
  float x = abs(ang) / PI;           // mirrored: 0 = bottom, 1 = top
  float fx = 0.015 + pow(x, 1.15) * 0.74;

  float R0 = 0.235 + uBass * 0.022 + uBeatPulse * 0.006;
  vec3 col = uPal[0] * 0.35;

  // --- background: warp dust streaking out of the core
  float speed = uWarp;
  for (int L = 0; L < 3; L++) {
    float fl = float(L);
    float lr = log(max(r, 1e-3)) * (3.0 + fl) - speed * (1.2 + fl * 0.6);
    float a = (ang / TAU + 0.5) * (90.0 + fl * 60.0);
    vec2 cell = vec2(floor(a), floor(lr));
    float h = hash12(cell + fl * 17.0);
    if (h > 0.86) {
      vec2 f = vec2(fract(a) - 0.5, fract(lr) - 0.5);
      float streak = exp(-f.x * f.x * 60.0) * smoothstep(0.5, 0.0, abs(f.y)) ;
      float tw = 0.4 + 0.6 * hash12(cell + 3.1);
      col += mix(uPal[4], pal(h * 3.0), 0.5) * streak * tw * smoothstep(R0, R0 + 0.35, r) * (0.10 + uEnergy * 0.35 + uDrop * 0.45) * (1.0 - fl * 0.25);
    }
  }
  // god rays
  float rays = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    rays += pow(0.5 + 0.5 * sin(ang * (7.0 + fi * 5.0) + uTime * (0.2 + fi * 0.13) * (mod(fi, 2.0) * 2.0 - 1.0)), 6.0);
  }
  col += pal(0.15 + uTime * 0.02) * rays * exp(-max(r - R0, 0.0) * 2.4) * smoothstep(R0, R0 + 0.05, r) * (0.025 + uEnergy * 0.06 + uDrop * 0.12);
  col += uPal[1] * exp(-max(r - R0, 0.0) * 4.5) * smoothstep(R0 - 0.02, R0 + 0.02, r) * (0.05 + uBass * 0.14);

  // --- echo rings (history layers)
  for (int i = 5; i >= 0; i--) {
    float fi = float(i);
    float age = fi * 0.006;
    float s = smoothSpec(fx, age);
    s = pow(s, 1.35);
    float R = R0 + 0.012 + s * (0.20 + 0.045 * fi) * (1.0 + uIntensity * 0.35);
    float d = r - R;
    vec3 c = mix(neon(0.08 + fi * 0.16 + uTime * 0.015), uPal[4], 0.18 * (1.0 - fi / 5.0));
    float fade = 1.0 - fi * 0.13;
    float inside = smoothstep(R0, R0 + 0.004, r) * smoothstep(0.003, -0.003, d);
    col += c * inside * (0.035 + 0.02 * (1.0 - fi / 5.0)) * fade;
    float line = exp(-abs(d) * (700.0 - fi * 80.0)) * 1.4 + exp(-abs(d) * 70.0) * 0.18;
    col += c * line * fade * (0.6 + uIntensity * 0.6);
  }

  // --- crisp capsule bars (inside the ring, pointing in)
  if (uVariant > 0.5) {
    float nb = 72.0;
    float xi = x * nb;
    float cell = floor(xi);
    float cx = (cell + 0.5) / nb;
    float bs = specFast(0.015 + pow(cx, 1.15) * 0.74);
    float len = 0.006 + bs * 0.085;
    float w = PI * R0 / nb * 0.32;
    float lx = (fract(xi) - 0.5) * PI * r / nb;
    float rr = (R0 - 0.012) - r;
    float dseg = length(vec2(lx, rr - clamp(rr, 0.0, len))) - w * 0.5;
    float aa = 1.5 / uRes.y;
    float m = smoothstep(aa, -aa, dseg);
    col = mix(col, pal(0.1 + cx * 0.6) * (1.2 + bs * 2.0), m * smoothstep(0.02, 0.07, r));
  }

  // --- core disc
  float coreR = R0 - (uVariant > 0.5 ? 0.11 : 0.012);
  float edge = smoothstep(coreR + 0.002, coreR - 0.002, r);
  if (edge > 0.0) {
    vec3 core;
    if (uHasArt > 0.5) {
      vec2 auv = uv / (coreR * 2.0);
      auv = rot(uArtSpin) * auv;
      auv = auv + 0.5;
      core = texture(uArt, vec2(auv.x, 1.0 - auv.y)).rgb;
      core = pow(core, vec3(2.2)) * (0.75 + uBass * 0.3 + uDrop * 0.35);
      core *= 1.0 - smoothstep(coreR * 0.75, coreR, r) * 0.35;
    } else {
      float n = fbm(vec3(uv * 6.0, uTime * 0.15));
      core = mix(uPal[0] * 0.8, uPal[1], smoothstep(-0.2, 0.9, n) * 0.35) * (0.5 + uBass * 0.6);
      core += uPal[4] * pow(1.0 - r / coreR, 6.0) * 0.08;
    }
    col = mix(col, core, edge);
  }
  // ring border
  col += mix(uPal[4], uPal[3], 0.3) * exp(-abs(r - coreR) * 900.0) * (0.9 + uKick * 2.0);
  col += uPal[3] * exp(-abs(r - coreR) * 120.0) * (0.12 + uKick * 0.4);

  // drop shockwave
  if (uShock > 0.001) {
    float sr = R0 + (1.0 - uShock) * 1.4;
    // a crisp ring with a soft wake, fading as it expands (no full-frame white haze)
    float fade = uShock * uShock;
    col += mix(uPal[4], uPal[2], 0.35) * (exp(-abs(r - sr) * 140.0) * 1.8 + exp(-max(sr - r, 0.0) * 9.0) * step(r, sr) * 0.12) * fade;
  }
  o = vec4(col, 1.0);
}`;

export class HaloScene {
  constructor(gl, shared) {
    this.gl = gl;
    this.name = 'HALO';
    this.p = new Program(gl, FULLSCREEN_VS, FS, 'halo');
    this.art = createTexture(gl, 1, 1, { data: new Uint8Array([0, 0, 0, 255]) });
    this.hasArt = 0;
    this.spin = 0; this.spinVel = 0;
    this.warp = 0;
    this.variant = 1;
    this.artSpin = 0;
    this.ringScale = 1; this.ringScaleTarget = 1;
  }
  setArt(img) {
    const gl = this.gl;
    if (!img) { this.hasArt = 0; return; }
    gl.bindTexture(gl.TEXTURE_2D, this.art);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    this.hasArt = 1;
  }
  onCut(rnd, big) {
    this.spinVel += (rnd() - 0.5) * (big ? 3 : 1.2);
    this.variant = rnd() < 0.7 ? 1 : 0;
    this.ringScaleTarget = big ? 1.15 : 0.9 + rnd() * 0.25;
    this.ringScale = this.ringScaleTarget * (big ? 1.25 : 1.06);
  }
  render(target, f, U) {
    const gl = this.gl;
    const dt = Math.min(f.dt, 0.05);
    this.spinVel *= Math.exp(-dt * 1.5);
    this.spin += dt * (this.spinVel + f.tension * 1.5);
    this.warp += dt * (0.25 + f.energy * 1.2 + f.drop * 6 + f.tension * 2.5);
    this.artSpin += dt * (0.05 + f.tension * 0.8);
    this.ringScale += (this.ringScaleTarget - this.ringScale) * (1 - Math.exp(-dt * 3));
    target.bind();
    gl.disable(gl.BLEND);
    this.p.use().set(U).set({
      uArt: this.art, uHasArt: this.hasArt, uSpin: this.spin, uWarp: this.warp, uVariant: this.variant,
      uShock: f.drop, uRingScale: this.ringScale, uArtSpin: this.artSpin,
    });
    drawFullscreen(gl);
  }
  dispose() { this.p.dispose(); this.gl.deleteTexture(this.art); }
}
