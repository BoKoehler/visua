// HORIZON — fly over the song. The spectrum history becomes a glowing landscape: new sound rises at
// the horizon in front of a striped sun and rolls toward the camera. Bass carves the outer
// mountains, treble ripples the valley, the sun breathes with the kick.

import { Program, drawFullscreen, FULLSCREEN_VS } from '../gl.js';
import { COMMON, NOISE } from '../glsl.js';
import { mat4, perspective, lookAt, multiply, lerp } from '../math.js';

const GX = 220, GZ = 180;

const TERRAIN = `
uniform float uRowBase, uW, uD, uHeight;
float terrainH(vec2 uv){
  float xs = abs(uv.x * 2.0 - 1.0);
  float road = smoothstep(0.07, 0.24, xs);
  float fx = clamp(0.03 + (1.0 - (xs - 0.12) / 0.88) * 0.72, 0.02, 0.78);
  float age = 1.0 - uv.y;
  float s = specHist(fx, age);
  float row = uRowBase - age * (uSpecRows - 1.0);
  float hills = 0.5 + 0.5 * sin(uv.x * 23.0 + row * 0.21) * sin(uv.x * 9.0 - row * 0.13);
  return (pow(s, 1.3) * (0.35 + 1.5 * xs) + hills * xs * xs * 0.3) * road;
}
`;

const MESH_VS = COMMON + TERRAIN + `
layout(location = 0) in vec2 aUV;
uniform mat4 uVP;
uniform vec3 uEye;
out vec3 vPos; out float vH; out vec2 vGrid; out float vV;
void main(){
  float h = terrainH(aUV);
  vec3 p = vec3((aUV.x * 2.0 - 1.0) * uW, h * uHeight, -aUV.y * uD);
  vPos = p; vH = h; vV = aUV.y;
  float age = 1.0 - aUV.y;
  vGrid = vec2(aUV.x * ${(GX - 1).toFixed(1)} * 0.5, (uRowBase - age * (uSpecRows - 1.0)) * 0.5);
  gl_Position = uVP * vec4(p, 1.0);
}`;

const MESH_FS = COMMON + `
in vec3 vPos; in float vH; in vec2 vGrid; in float vV;
uniform vec3 uEye;
uniform vec3 uFogCol;
out vec4 o;
float gridLine(float x, float w){
  float d = abs(fract(x - 0.5) - 0.5);
  float fw = fwidth(x) * w;
  return 1.0 - smoothstep(0.0, fw + 1e-4, d);
}
void main(){
  float dist = length(vPos - uEye);
  float lx = gridLine(vGrid.x, 1.2);
  float lz = gridLine(vGrid.y, 1.2);
  float lines = max(lx, lz * 0.85);
  float hN = clamp(vH * 0.7, 0.0, 1.0);
  vec3 lineCol = mix(uPal[1], uPal[3], smoothstep(0.05, 0.7, hN));
  lineCol = mix(lineCol, uPal[4], smoothstep(0.75, 1.0, hN));
  vec3 surf = uPal[0] * 0.5 + lineCol * (0.015 + hN * 0.06);
  float glow = 0.35 + hN * 1.9 + uKick * 0.35 * uFx + uDrop * 1.5;
  vec3 col = surf + lineCol * lines * glow;
  // newest edge sparkle
  col += uPal[4] * smoothstep(0.985, 1.0, vV) * (0.5 + uEnergy);
  float fog = 1.0 - exp(-dist * 0.055);
  col = mix(col, uFogCol, fog);
  col *= smoothstep(0.0, 0.06, vV);
  o = vec4(col, 1.0);
}`;

const SKY_FS = COMMON + NOISE + `
in vec2 vUv; out vec4 o;
uniform float uHorizon, uSunR;
uniform vec3 uFogCol;
uniform float uSunPhase;
void main(){
  vec2 uv = vUv;
  float ar = uRes.x / uRes.y;
  float t = uv.y - uHorizon;
  vec3 top = uPal[0] * 0.25;
  vec3 col = mix(uFogCol, top, smoothstep(0.0, 0.55, t));
  // stars
  vec2 g = vec2(uv.x * ar, uv.y) * 160.0;
  vec2 id = floor(g);
  float st = hash12(id);
  if (st > 0.988 && t > 0.05) { vec2 f = fract(g) - 0.5; col += uPal[4] * exp(-dot(f, f) * 35.0) * 0.5 * smoothstep(0.05, 0.4, t) * (0.5 + 0.5 * sin(uTime * 3.0 + st * 50.0)); }
  // sun
  vec2 sc = vec2(0.5, uHorizon + uSunR * 0.62);
  vec2 d = vec2((uv.x - sc.x) * ar, uv.y - sc.y);
  float r = length(d);
  float sy = (uv.y - sc.y) / uSunR; // -1 bottom .. 1 top
  // hot highlight at the crown, through the accent, into the primary at the base (a real gradient,
  // not a white disc once bloom gets to it)
  vec3 sunCol = mix(uPal[1], uPal[3], smoothstep(-0.95, 0.15, sy));
  sunCol = mix(sunCol, uPal[4], smoothstep(0.1, 1.0, sy) * 0.75);
  float disc = smoothstep(uSunR, uSunR - 0.002, r);
  // stripes in the lower half, scrolling down
  float sp = sy * 9.0 + uSunPhase;
  float gap = smoothstep(0.15, -0.9, sy) * 0.42;
  float stripe = step(gap, fract(sp));
  disc *= mix(1.0, stripe, step(sy, 0.15));
  col += sunCol * disc * (0.55 + uBass * 0.3 + uDrop * 0.7);
  col += mix(sunCol, uPal[1], 0.4) * exp(-max(r - uSunR, 0.0) * 12.0) * (0.07 + uBass * 0.1 + uDrop * 0.35) * smoothstep(-0.02, 0.02, t + 0.02);
  // horizon line
  col += uPal[3] * exp(-abs(t) * 260.0) * (0.25 + uEnergy * 0.4);
  o = vec4(col, 1.0);
}`;

export class HorizonScene {
  constructor(gl) {
    this.gl = gl;
    this.name = 'HORIZON';
    this.mesh = new Program(gl, MESH_VS, MESH_FS, 'horizon:mesh');
    this.sky = new Program(gl, FULLSCREEN_VS, SKY_FS, 'horizon:sky');
    // grid
    const verts = new Float32Array(GX * GZ * 2);
    let k = 0;
    for (let j = 0; j < GZ; j++) for (let i = 0; i < GX; i++) { verts[k++] = i / (GX - 1); verts[k++] = j / (GZ - 1); }
    const idx = new Uint16Array((GX - 1) * (GZ - 1) * 6);
    k = 0;
    for (let j = GZ - 2; j >= 0; j--) { // far rows first (painter's order, no depth buffer needed)
      for (let i = 0; i < GX - 1; i++) {
        const a = j * GX + i, b = a + 1, c = a + GX, d = c + 1;
        idx[k++] = c; idx[k++] = d; idx[k++] = a;
        idx[k++] = a; idx[k++] = d; idx[k++] = b;
      }
    }
    this.count = idx.length;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.view = mat4(); this.proj = mat4(); this.vp = mat4();
    this.shot = 0;
    this.cam = { y: 1.5, z: 2.2, tilt: -0.05, roll: 0, x: 0 };
    this.camT = { y: 1.5, z: 2.2, tilt: -0.05, x: 0 };
    this.sunPhase = 0;
    this.fog = new Float32Array(3);
  }
  onCut(rnd, big) {
    this.shot = Math.floor(rnd() * 3);
    const shots = [
      { y: 1.45, z: 2.2, tilt: -0.04, x: 0 },
      { y: 4.2, z: 4.0, tilt: -0.22, x: 0 },
      { y: 0.9, z: 1.0, tilt: 0.0, x: (rnd() - 0.5) * 6 },
    ];
    Object.assign(this.camT, shots[this.shot]);
    Object.assign(this.cam, shots[this.shot]);
    this.cam.y += big ? 1.5 : 0.4;
    this.cam.roll = (rnd() - 0.5) * (big ? 0.3 : 0.12);
  }
  render(target, f, U) {
    const gl = this.gl;
    const dt = Math.min(f.dt, 0.05);
    const c = this.cam, t = this.camT;
    const k = 1 - Math.exp(-dt * 1.6);
    c.y = lerp(c.y, t.y + f.bass * 0.12 - f.tension * 0.35, k);
    c.z = lerp(c.z, t.z, k); c.x = lerp(c.x, t.x, k);
    c.tilt = lerp(c.tilt, t.tilt + f.tension * 0.08, k);
    c.roll = lerp(c.roll, Math.sin(U.uTime * 0.31) * 0.03 * (1 + f.intensity), 1 - Math.exp(-dt * 0.8));
    const eye = [c.x, c.y, c.z];
    const look = [c.x * 0.3, c.y + Math.tan(c.tilt) * 20, c.z - 20];
    lookAt(this.view, eye, look, [Math.sin(c.roll), Math.cos(c.roll), 0]);
    const aspect = target.w / target.h;
    const fov = (58 + f.drop * 14 - f.tension * 8) * Math.PI / 180;
    perspective(this.proj, fov, aspect, 0.05, 200);
    multiply(this.vp, this.proj, this.view);
    // horizon screen position (project a far point straight ahead)
    const fp = [c.x, 0, -1000];
    const vp = this.vp;
    const cy = vp[1] * fp[0] + vp[5] * fp[1] + vp[9] * fp[2] + vp[13];
    const cw = vp[3] * fp[0] + vp[7] * fp[1] + vp[11] * fp[2] + vp[15];
    const horizon = Math.min(0.95, Math.max(0.05, (cy / cw) * 0.5 + 0.5));
    this.sunPhase += dt * (0.25 + f.energy * 0.6);
    const P = U.uPal;
    this.fog[0] = (P[6] * 0.5 + P[9] * 0.5) * 0.14; this.fog[1] = (P[7] * 0.5 + P[10] * 0.5) * 0.14; this.fog[2] = (P[8] * 0.5 + P[11] * 0.5) * 0.14;

    target.bind();
    gl.disable(gl.BLEND);
    this.sky.use().set(U).set({ uHorizon: horizon, uSunR: 0.2 + f.bass * 0.012 + f.drop * 0.03, uFogCol: this.fog, uSunPhase: this.sunPhase });
    drawFullscreen(gl);
    this.mesh.use().set(U).set({
      uVP: this.vp, uEye: eye, uRowBase: U.uRowBase, uW: 16, uD: 36, uHeight: 2.0 + f.intensity * 0.8 + f.drop * 1.2, uFogCol: this.fog,
    });
    gl.bindVertexArray(this.vao);
    gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
  }
  dispose() {
    const gl = this.gl;
    this.mesh.dispose(); this.sky.dispose();
    gl.deleteBuffer(this.vbo); gl.deleteBuffer(this.ibo); gl.deleteVertexArray(this.vao);
  }
}
