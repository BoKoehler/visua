// WARP — raymarched neon tunnel. Every ring is a slice of spectrum history, so the song literally
// streams past you: newest sound in front, the last seconds rushing by. Speed follows energy, the
// tunnel twists on builds and slams forward on drops.

import { Program, drawFullscreen, FULLSCREEN_VS } from '../gl.js';
import { COMMON } from '../glsl.js';

const FS = COMMON + `
in vec2 vUv; out vec4 o;
uniform float uZ, uTwist, uSides, uRoll, uFov, uRingGap;

float sdOct(vec2 p, float r, float n){
  float a = atan(p.y, p.x);
  float seg = TAU / n;
  float b = mod(a + seg * 0.5, seg) - seg * 0.5;
  return length(p) * cos(b) - r;
}

vec2 tunnelXY(vec3 p){
  return rot(p.z * 0.045 + uTwist) * p.xy;
}

// returns distance to ring frames (x) and the tunnel wall (y)
vec2 map(vec3 p, out float ringId, out float segX){
  vec2 q = tunnelXY(p);
  float zc = p.z / uRingGap;
  ringId = floor(zc + 0.5);
  float zl = (zc - ringId) * uRingGap;
  float a = atan(q.y, q.x);
  segX = abs(a) / PI;
  float shell = sdOct(q, 2.0, uSides);
  float frame = max(abs(zl) - 0.05, abs(shell) - 0.07);
  float wall = -sdOct(q, 2.35, uSides);
  return vec2(frame, wall);
}

void main(){
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  uv = rot(uRoll) * uv;
  vec3 ro = vec3(0.0, 0.0, uZ);
  vec3 rd = normalize(vec3(uv * uFov, -1.0));
  float t = 0.1;
  vec3 glow = vec3(0.0);
  float ringId, segX;
  vec3 hitCol = vec3(0.0);
  float hit = 0.0;
  for (int i = 0; i < 72; i++) {
    vec3 p = ro + rd * t;
    vec2 dd = map(p, ringId, segX);
    float d = min(dd.x, dd.y);
    // age of this ring relative to the camera (0 = just ahead)
    float ahead = (uZ - ringId * uRingGap) / 40.0;
    float s = specHist(0.02 + pow(segX, 1.2) * 0.72, clamp(ahead * 0.3, 0.0, 1.0));
    vec3 c = neon(segX * 0.55 + ringId * 0.017);
    float sv = pow(s, 1.7);
    vec3 lit = c * (0.04 + sv * 2.3) + uPal[4] * pow(s, 4.0) * 1.4;
    glow += lit * exp(-dd.x * 38.0) * 0.0085 * (1.0 + uDrop * 0.6);
    if (d < 0.002) { hit = 1.0; hitCol = dd.x < dd.y ? lit : c * (0.015 + sv * 0.05); break; }
    t += max(d * 0.85, 0.01);
    if (t > 60.0) break;
  }
  vec3 col = uPal[0] * 0.35 + glow;
  float fog = exp(-t * 0.055);
  col += hitCol * hit * fog * 0.6;
  // vanishing point: a small hot core, not a wash
  float vr = length(uv);
  col += mix(uPal[4], uPal[3], 0.35) * exp(-vr * 16.0) * (0.06 + uEnergy * 0.2 + uDrop * 0.5);
  col += uPal[2] * exp(-vr * 3.5) * 0.025;
  o = vec4(col, 1.0);
}`;

export class WarpScene {
  constructor(gl) {
    this.gl = gl;
    this.name = 'WARP';
    this.p = new Program(gl, FULLSCREEN_VS, FS, 'warp');
    this.z = 0; this.twist = 0; this.twistVel = 0.2; this.sides = 8; this.roll = 0; this.rollVel = 0;
  }
  onCut(rnd, big) {
    this.sides = [6, 8, 8, 12, 4][Math.floor(rnd() * 5)];
    this.twistVel = (rnd() - 0.5) * 1.2;
    this.rollVel = (rnd() - 0.5) * (big ? 2.0 : 0.8);
  }
  render(target, f, U) {
    const gl = this.gl;
    const dt = Math.min(f.dt, 0.05);
    // Spectrum history scrolls at a fixed row rate; ring spacing matches it so rings carry history.
    const speed = 6 + f.energy * 10 + f.drop * 40 + f.tension * 8;
    this.z -= dt * speed;
    this.twist += dt * (this.twistVel + f.tension * 1.6);
    this.rollVel *= Math.exp(-dt * 1.2);
    this.roll += dt * (this.rollVel + Math.sin(U.uTime * 0.2) * 0.05);
    target.bind();
    gl.disable(gl.BLEND);
    this.p.use().set(U).set({
      uZ: this.z, uTwist: this.twist, uSides: this.sides, uRoll: this.roll,
      uFov: 1.0 + f.drop * 0.35 + f.tension * 0.2, uRingGap: 1.6,
    });
    drawFullscreen(gl);
  }
  dispose() { this.p.dispose(); }
}
