// NEBULA — GPGPU particle swarm. Up to 1M particles advected through curl noise, held to morphing
// forms whose surfaces are displaced by the live spectrum (each particle "listens" to one frequency).
// Kicks push, builds compress and spin, drops detonate.

import { Program, RenderTarget, drawFullscreen, FULLSCREEN_VS } from '../gl.js';
import { COMMON, NOISE } from '../glsl.js';
import { mat4, perspective, lookAt, multiply, lerp } from '../math.js';

const SHAPES = `
vec3 shape(float id, vec2 h, vec2 h2){
  float u = h.x, v = h.y;
  if (id < 0.5) { // sphere
    float z = v * 2.0 - 1.0; float r = sqrt(1.0 - z * z); float ph = u * TAU;
    return vec3(r * cos(ph), z, r * sin(ph)) * 1.65;
  } else if (id < 1.5) { // torus
    float a = u * TAU, b = v * TAU;
    return vec3((1.75 + 0.55 * cos(b)) * cos(a), 0.55 * sin(b), (1.75 + 0.55 * cos(b)) * sin(a));
  } else if (id < 2.5) { // spiral galaxy
    float r = pow(v, 0.7) * 2.8;
    float arm = floor(h2.x * 3.0);
    float a = arm * TAU / 3.0 + r * 1.9 + (h2.y - 0.5) * 0.5;
    return vec3(r * cos(a), (h2.x - 0.5) * 0.18 * (1.0 - v), r * sin(a));
  } else if (id < 3.5) { // double helix
    float t = v * 2.0 - 1.0;
    float a = t * 9.0 + (u < 0.5 ? 0.0 : PI);
    float rr = 0.75 + (h2.x - 0.5) * 0.12;
    if (h2.y < 0.18) { a = floor(t * 9.0 / PI * 2.0) * PI * 0.5; rr = (h2.x * 2.0 - 1.0) * 0.75; }
    return vec3(rr * cos(a), t * 2.4, rr * sin(a));
  } else if (id < 4.5) { // spectral plane (3D spectrogram)
    float x = u * 2.0 - 1.0;
    float z = v * 2.0 - 1.0;
    float s = specHist(abs(x) * 0.8 + 0.02, (z * 0.5 + 0.5));
    return vec3(x * 2.8, s * 1.6 - 0.6, z * 2.8);
  } else { // cube lattice shell
    vec3 p = vec3(u, v, h2.x) * 2.0 - 1.0;
    float f = floor(h2.y * 3.0);
    if (f < 0.5) p.x = sign(p.x); else if (f < 1.5) p.y = sign(p.y); else p.z = sign(p.z);
    return p * 1.35;
  }
}
`;

const INIT_FS = COMMON + `
in vec2 vUv;
layout(location = 0) out vec4 oPos;
layout(location = 1) out vec4 oVel;
uniform float uShapeA;
` + SHAPES + `
void main(){
  vec2 ij = gl_FragCoord.xy;
  vec2 h = hash22(ij + 0.5), h2 = hash22(ij * 1.7 + 11.3);
  vec3 p = shape(uShapeA, h, h2) + (hash33(vec3(ij, 3.0)) - 0.5) * 0.2;
  oPos = vec4(p, hash12(ij + 4.0));
  oVel = vec4(0.0);
}`;

const SIM_FS = COMMON + NOISE + `
in vec2 vUv;
layout(location = 0) out vec4 oPos;
layout(location = 1) out vec4 oVel;
uniform sampler2D uPos, uVel;
uniform float uShapeA, uShapeB, uMorph, uSimT;
` + SHAPES + `
void main(){
  ivec2 ij = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uPos, ij, 0);
  vec4 V = texelFetch(uVel, ij, 0);
  vec2 fij = vec2(ij);
  vec2 h = hash22(fij + 0.5), h2 = hash22(fij * 1.7 + 11.3);
  float dt = min(uDt, 0.05);
  float band = fract(h.x * 7.31 + h.y * 3.17);
  float s = specFast(band * 0.82 + 0.02);
  vec3 tA = shape(uShapeA, h, h2), tB = shape(uShapeB, h, h2);
  vec3 target = mix(tA, tB, uMorph);
  // each particle listens to one band: it rides out along the surface normal with that band
  // builds charge the form: it contracts into a dense, fast-spinning core that the drop detonates
  float swell = (1.0 + uBass * 0.06 + uDrop * 0.3) * (1.0 - uTension * 0.5);
  target = target * swell + normalize(target + vec3(1e-4)) * s * (0.3 + 0.35 * uIntensity);
  vec3 p = P.xyz, v = V.xyz;
  vec3 n = normalize(p + vec3(1e-4));
  vec3 force = (target - p) * (4.0 + uIntensity * 3.0 + uTension * 3.0) * (1.0 - uDrop * 0.7);
  force += curlNoise(p * 0.55 + vec3(0.0, uSimT * 0.07, uSimT * 0.03)) * (0.35 + uEnergy * 0.9 + uHigh * 0.6 + uTension * 0.5);
  force += n * uKick * (1.2 + 3.5 * s) * (0.5 + uIntensity);
  force += n * uDrop * 6.0 * (0.4 + h.y);
  force += cross(vec3(0.0, 1.0, 0.0), p) * 4.5 * uTension;
  force += cross(vec3(0.0, 1.0, 0.0), p) * uSnare * 1.5;
  v += force * dt;
  v *= exp(-dt * (3.2 - uDrop * 1.0));
  p += v * dt;
  float life = P.w - dt * (0.12 + uHigh * 0.25 + h2.x * 0.1);
  if (life < 0.0 || length(p) > 7.5) {
    p = target + (hash33(vec3(fij, uSimT)) - 0.5) * 0.15;
    v = vec3(0.0);
    life = 0.6 + h2.y * 0.4;
  }
  oPos = vec4(p, life);
  oVel = vec4(v, s);
}`;

const DRAW_VS = COMMON + `
uniform sampler2D uPos, uVel;
uniform mat4 uVP;
uniform int uSize;
uniform float uPointScale, uGain;
out vec3 vCol;
void main(){
  int id = gl_VertexID;
  ivec2 ij = ivec2(id % uSize, id / uSize);
  vec4 P = texelFetch(uPos, ij, 0);
  vec4 V = texelFetch(uVel, ij, 0);
  vec2 h = hash22(vec2(ij) + 0.5);
  vec4 clip = uVP * vec4(P.xyz, 1.0);
  gl_Position = clip;
  float speed = length(V.xyz);
  float band = fract(h.x * 7.31 + h.y * 3.17);
  float size = uPointScale * (0.55 + h.y * 0.9) * (1.0 + V.w * 0.6);
  float px = size / max(clip.w, 0.1);
  gl_PointSize = clamp(px, 1.0, 6.0);
  vec3 c = pal(band * 0.75 + 0.05);
  c = mix(c, uPal[4], clamp(speed * 0.025 + V.w * V.w * 0.3, 0.0, 0.45));
  float fade = smoothstep(0.0, 0.15, P.w) * smoothstep(1.0, 0.85, P.w);
  float bright = uGain * (0.25 + V.w * 1.4 + min(speed, 8.0) * 0.04) * (0.7 + uIntensity * 0.5) * (1.0 + uTension * 0.9);
  // energy-conserving: sub-pixel points are dimmer, large points spread their energy
  bright *= clamp(px * px, 0.3, 1.0) * 4.0 / (4.0 + gl_PointSize * gl_PointSize);
  vCol = c * bright * fade;
}`;

const DRAW_FS = COMMON + `
in vec3 vCol;
out vec4 o;
void main(){
  vec2 q = gl_PointCoord - 0.5;
  float d = dot(q, q);
  float a = exp(-d * 30.0);
  o = vec4(vCol * a, 1.0);
}`;

const BG_FS = COMMON + NOISE + `
in vec2 vUv; out vec4 o;
uniform vec3 uCamDir;
void main(){
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  float r = length(uv);
  vec3 col = uPal[0] * 0.6;
  float n = fbm(vec3(uv * 1.6 + uCamDir.xz * 0.3, uTime * 0.03));
  col += pal(0.1 + n * 0.3) * smoothstep(0.1, 0.9, n * 0.5 + 0.5) * 0.06 * (0.5 + uIntensity);
  col += uPal[1] * exp(-r * 3.0) * (0.05 + uBass * 0.08 + uDrop * 0.4);
  col += mix(uPal[3], uPal[4], 0.3) * exp(-r * 5.0) * uTension * uTension * 0.22; // charging core
  // stars
  vec2 g = uv * 120.0 + uCamDir.xz * 40.0;
  vec2 id = floor(g);
  float st = hash12(id);
  if (st > 0.985) { vec2 f = fract(g) - 0.5; col += uPal[4] * exp(-dot(f, f) * 40.0) * (0.3 + 0.7 * hash12(id + 1.0)) * (0.4 + uHat * 0.6); }
  o = vec4(col, 1.0);
}`;

export class NebulaScene {
  constructor(gl, shared) {
    this.gl = gl;
    this.shared = shared;
    this.name = 'NEBULA';
    const fmt = gl.caps.floatRT
      ? { internalFormat: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, filter: gl.NEAREST }
      : { internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT, filter: gl.NEAREST };
    this.fmt = fmt;
    this.size = shared.quality === 'high' ? 1024 : shared.quality === 'low' ? 256 : 512;
    this.makeTargets();
    this.initP = new Program(gl, FULLSCREEN_VS, INIT_FS, 'nebula:init');
    this.simP = new Program(gl, FULLSCREEN_VS, SIM_FS, 'nebula:sim');
    this.drawP = new Program(gl, DRAW_VS, DRAW_FS, 'nebula:draw');
    this.bgP = new Program(gl, FULLSCREEN_VS, BG_FS, 'nebula:bg');
    this.view = mat4(); this.proj = mat4(); this.vp = mat4();
    this.shapeA = 0; this.shapeB = 0; this.morph = 1;
    this.simT = 0;
    this.cam = { az: 0.4, el: 0.25, dist: 6.2, roll: 0 };
    this.camTarget = { el: 0.25, dist: 6.2 };
    this.spin = 0;
    this.initialized = false;
  }

  makeTargets() {
    const gl = this.gl;
    if (this.a) { this.a.dispose(); this.b.dispose(); }
    this.a = new RenderTarget(gl, this.size, this.size, [this.fmt, this.fmt]);
    this.b = new RenderTarget(gl, this.size, this.size, [this.fmt, this.fmt]);
    this.initialized = false;
  }

  setQuality(q) {
    const size = q === 'high' ? 1024 : q === 'low' ? 256 : 512;
    if (size !== this.size) { this.size = size; this.makeTargets(); }
  }

  onCut(rnd, big) {
    const next = Math.floor(rnd() * 6);
    this.shapeA = this.morph > 0.5 ? this.shapeB : this.shapeA;
    this.shapeB = next === this.shapeA ? (next + 1) % 6 : next;
    this.morph = 0;
    this.cam.az += (rnd() - 0.5) * 2.4;
    this.camTarget.el = (rnd() - 0.35) * 1.0;
    this.camTarget.dist = big ? 4.6 + rnd() * 1.4 : 5.4 + rnd() * 2.5;
    this.cam.el = this.camTarget.el;
    this.cam.dist = this.camTarget.dist + (big ? 1.2 : 0.6);
    this.cam.roll = (rnd() - 0.5) * 0.35;
  }

  render(target, f, U) {
    const gl = this.gl;
    const dt = Math.min(f.dt, 0.05);
    this.simT += dt * (0.6 + f.energy + f.drop * 3);
    this.morph = Math.min(1, this.morph + dt * 0.45);
    const morphE = this.morph * this.morph * (3 - 2 * this.morph);

    if (!this.initialized) {
      this.a.bind();
      this.initP.use().set(U).set({ uShapeA: this.shapeB });
      gl.disable(gl.BLEND);
      drawFullscreen(gl);
      this.initialized = true;
    }
    // simulate
    this.b.bind();
    gl.disable(gl.BLEND);
    this.simP.use().set(U).set({
      uPos: this.a.textures[0], uVel: this.a.textures[1],
      uShapeA: this.shapeA, uShapeB: this.shapeB, uMorph: morphE, uSimT: this.simT,
    });
    drawFullscreen(gl);
    const t = this.a; this.a = this.b; this.b = t;

    // camera
    this.spin += dt * (0.08 + f.energy * 0.12 + f.tension * 0.8 + f.drop * 0.6);
    const c = this.cam;
    c.dist = lerp(c.dist, Math.max(4.4, this.camTarget.dist - f.tension * 1.2 - f.drop * 0.6), 1 - Math.exp(-dt * 1.2));
    c.el = lerp(c.el, this.camTarget.el, 1 - Math.exp(-dt * 0.8));
    c.roll *= Math.exp(-dt * 0.3);
    const az = c.az + this.spin;
    const eye = [Math.cos(az) * Math.cos(c.el) * c.dist, Math.sin(c.el) * c.dist, Math.sin(az) * Math.cos(c.el) * c.dist];
    const up = [Math.sin(c.roll), Math.cos(c.roll), 0];
    lookAt(this.view, eye, [0, 0, 0], up);
    perspective(this.proj, (52 - f.drop * 10 + f.tension * 6) * Math.PI / 180, target.w / target.h, 0.1, 100);
    multiply(this.vp, this.proj, this.view);

    target.bind();
    this.bgP.use().set(U).set({ uCamDir: [Math.cos(az), 0, Math.sin(az)] });
    drawFullscreen(gl);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const n = this.size * this.size;
    const pointScale = target.h * 0.0042 * (1024 / this.size) ** 0.5;
    this.drawP.use().set(U).set({
      uPos: this.a.textures[0], uVel: this.a.textures[1], uVP: this.vp, uSize: this.size,
      uPointScale: pointScale * 5.0, uGain: 0.11 * Math.pow(512 / this.size, 1.6) * (0.85 + f.drop * 1.2),
    });
    gl.bindVertexArray(gl.emptyVAO);
    gl.drawArrays(gl.POINTS, 0, n);
    gl.disable(gl.BLEND);
  }

  dispose() {
    this.a.dispose(); this.b.dispose();
    this.initP.dispose(); this.simP.dispose(); this.drawP.dispose(); this.bgP.dispose();
  }
}
