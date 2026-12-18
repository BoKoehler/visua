// Renderer: owns the GL context, spectrum history, scenes, transitions and the post pipeline, and
// turns the song state into "edit" camera moves (zoom punches, shake, roll, RGB split, glitch, flash).

import { createContext, createTexture } from './gl.js';
import { PostFX } from './post.js';
import { SPEC_N, WAVE_N } from '../audio/analyzer.js';
import { rng } from './math.js';
import { NebulaScene } from './scenes/nebula.js';
import { HaloScene } from './scenes/halo.js';
import { HorizonScene } from './scenes/horizon.js';
import { LiquidScene } from './scenes/liquid.js';
import { WarpScene } from './scenes/warp.js';
import { PrismScene } from './scenes/prism.js';

export const SCENES = {
  NEBULA: NebulaScene,
  HALO: HaloScene,
  HORIZON: HorizonScene,
  LIQUID: LiquidScene,
  WARP: WarpScene,
  PRISM: PrismScene,
};
const SPEC_ROWS = 256;
const ROW_RATE = 45;
const TRANSITIONS = { fade: 0, zoom: 1, glitch: 2, dissolve: 3 };

export class Renderer {
  constructor(canvas, palette, settings) {
    this.canvas = canvas;
    this.palette = palette;
    this.settings = settings;
    const gl = createContext(canvas);
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.post = new PostFX(gl);
    this.specData = new Float32Array(SPEC_N * 2);
    this.specTex = createTexture(gl, SPEC_N, SPEC_ROWS, { internalFormat: gl.RG16F, format: gl.RG, type: gl.FLOAT, data: new Float32Array(SPEC_N * SPEC_ROWS * 2) });
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    this.waveTex = createTexture(gl, WAVE_N, 1, { internalFormat: gl.R16F, format: gl.RED, type: gl.FLOAT, data: new Float32Array(WAVE_N) });
    this.lyricTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.lyricTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.lyricsVisible = false;

    this.row = 0; this.rowBase = 0; this.rowAcc = 0;
    this.instances = {};
    this.current = null; this.currentName = null;
    this.trans = null;
    this.sceneTime = 0; this.time = 0;
    this.scale = settings.renderScale || 1;
    this.maxScale = 1;
    this.frameEMA = 1 / 60; this.lastScaleChange = 0;
    this.glitchEnv = 0; this.invertEnv = 0; this.flashEnv = 0; this.panelEnv = 0;
    this.rand = rng(1234);
    this.rollSign = 1;
    this.art = null;
    this.U = {
      uPal: palette.current, uSpec: this.specTex, uWave: this.waveTex, uSpecRows: SPEC_ROWS,
      uRes: [1, 1],
    };
    this.outW = 1; this.outH = 1;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
  }

  get quality() { return this.settings.quality; }

  getScene(name) {
    if (!this.instances[name]) {
      const S = SCENES[name];
      this.instances[name] = new S(this.gl, { quality: this.settings.quality });
      if (name === 'HALO' && this.art) this.instances[name].setArt(this.art);
    }
    return this.instances[name];
  }

  setArt(img) {
    this.art = img;
    if (this.instances.HALO) this.instances.HALO.setArt(img);
  }

  setQuality(q) {
    for (const k in this.instances) if (this.instances[k].setQuality) this.instances[k].setQuality(q);
  }

  setScene(name, transition = 'fade', duration = 0.9) {
    if (!SCENES[name] || name === this.currentName) return;
    const next = this.getScene(name);
    if (this.current && transition !== 'cut') {
      this.trans = { from: this.current, type: TRANSITIONS[transition] ?? 0, t: 0, dur: duration, seed: this.rand() * 100 };
    } else {
      this.trans = null;
    }
    this.current = next;
    this.currentName = name;
    if (next.onCut) next.onCut(this.rand, false);
  }

  cut(big) {
    if (this.current && this.current.onCut) this.current.onCut(this.rand, big);
  }

  flash(amount) { this.flashEnv = Math.max(this.flashEnv, amount); }

  // Transition light colour: the palette's accent pulled toward its highlight.
  _tint() {
    const P = this.palette.current;
    return [P[9] * 0.6 + P[12] * 0.4, P[10] * 0.6 + P[13] * 0.4, P[11] * 0.6 + P[14] * 0.4];
  }

  resize(w, h) {
    this.outW = w; this.outH = h;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this._applyScale();
  }

  _applyScale() {
    const rw = Math.max(16, Math.round(this.outW * this.scale)), rh = Math.max(16, Math.round(this.outH * this.scale));
    this.post.resize(rw, rh);
    this.U.uRes = [rw, rh];
  }

  uploadLyrics(canvas, visible, style = 'edit') {
    this.lyricsVisible = visible;
    this.lyricStyle = style;
    if (!visible) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.lyricTex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  _adaptResolution(dt) {
    if (!this.settings.autoRes || this.settings.locked) return;
    this.frameEMA += (dt - this.frameEMA) * 0.05;
    this.lastScaleChange += dt;
    const maxScale = this.settings.renderScale || 1;
    if (this.frameEMA > 1 / 48 && this.scale > 0.45 && this.lastScaleChange > 1.2) {
      this.scale = Math.max(0.45, this.scale - 0.1); this.lastScaleChange = 0; this._applyScale();
    } else if (this.frameEMA < 1 / 58 && this.scale < maxScale && this.lastScaleChange > 4) {
      this.scale = Math.min(maxScale, this.scale + 0.05); this.lastScaleChange = 0; this._applyScale();
    } else if (this.scale > maxScale) { this.scale = maxScale; this._applyScale(); }
  }

  render(f, dt) {
    if (this.lost) return;
    const gl = this.gl;
    const S = this.settings;
    this._adaptResolution(dt);
    this.time += dt;

    // --- spectrum history (fixed row rate, smooth sub-row scroll)
    this.rowAcc += dt;
    while (this.rowAcc >= 1 / ROW_RATE) {
      this.rowAcc -= 1 / ROW_RATE;
      this.row = (this.row + 1) % SPEC_ROWS;
      this.rowBase++;
    }
    const sd = this.specData;
    for (let i = 0; i < SPEC_N; i++) { sd[i * 2] = f.spectrum[i]; sd[i * 2 + 1] = f.spectrumFast[i]; }
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, this.row, SPEC_N, 1, gl.RG, gl.FLOAT, sd);
    gl.bindTexture(gl.TEXTURE_2D, this.waveTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WAVE_N, 1, gl.RED, gl.FLOAT, f.wave);

    const fx = S.fx;
    this.sceneTime += dt * (0.7 + f.energy * 0.6 + f.drop * 1.5 + f.tension * 0.6);
    const U = this.U;
    U.uTime = this.sceneTime; U.uDt = dt;
    U.uBass = f.bass; U.uMid = f.mid; U.uHigh = f.high; U.uEnergy = f.energy; U.uLoud = f.loud;
    U.uKick = f.kick; U.uSnare = f.snare; U.uHat = f.hat;
    U.uBeat = f.beat; U.uBar = f.bar; U.uBeatPulse = f.beatPulse; U.uBarPulse = f.barPulse;
    U.uDrop = f.drop; U.uTension = f.tension; U.uIntensity = f.intensity; U.uBright = 1; U.uFx = fx;
    U.uPal = this.palette.current;
    U.uSpecV = (this.row + 0.5) / SPEC_ROWS;
    U.uSpecScroll = this.rowAcc * ROW_RATE;
    U.uRowBase = this.rowBase + this.rowAcc * ROW_RATE;

    if (!this.current) this.setScene('HALO', 'cut');
    const post = this.post;
    // --- scene(s)
    this.current.render(post.sceneA, f, U);
    let base = post.sceneA;
    if (this.trans) {
      const tr = this.trans;
      tr.t += dt / tr.dur;
      if (tr.t >= 1 || tr.from === this.current) this.trans = null;
      else {
        tr.from.render(post.sceneB, f, U);
        base = post.mixTransition(tr.type, tr.t, tr.seed, this._tint());
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // --- echo trails (drops)
    // frame-rate independent persistence (tuned at 60 fps)
    const trail = S.trails ? Math.pow(Math.min(0.82, 0.45 + 0.35 * f.inDrop) * (0.5 + 0.5 * f.inDrop), Math.min(4, dt * 60)) : 0;
    base = post.applyTrail(base, trail, 1.012 + f.kick * 0.01, 0.002 * this.rollSign);

    // --- edit camera
    if (f.dropHit) {
      this.flashEnv = Math.max(this.flashEnv, 1);
      this.rollSign = this.rand() < 0.5 ? -1 : 1;
      if (S.glitch) this.glitchEnv = 1;
      if (fx > 1.15 && !S.reduceFlash) this.invertEnv = 1;
    }
    if (f.snareHit && f.inDrop > 0.6 && S.glitch && this.rand() < 0.35) this.glitchEnv = Math.max(this.glitchEnv, 0.45);
    this.glitchEnv *= Math.exp(-dt / 0.07);
    this.invertEnv *= Math.exp(-dt / 0.045);
    // The impact is one blown-out frame that clears within ~0.2 s; the slower f.drop envelope only
    // drives motion (zoom, roll, shake), never exposure, so drops land hard and then read clearly.
    this.flashEnv *= Math.exp(-dt / 0.06);
    const hit = this.flashEnv;
    const T = this.time;
    const shakeAmp = fx * (f.drop * 0.014 + f.kick * 0.0028 * (0.3 + f.inDrop) + f.tension * 0.004 + f.snare * 0.0012 * f.inDrop);
    const shake = [
      (Math.sin(T * 61.3) * 0.6 + Math.sin(T * 23.7 + 1.3) * 0.4) * shakeAmp,
      (Math.sin(T * 53.1 + 2.1) * 0.6 + Math.sin(T * 31.9) * 0.4) * shakeAmp,
    ];
    const zoom = 1.025 + fx * (f.kick * 0.022 * (0.35 + f.intensity) + f.drop * 0.07 + f.beatPulse * 0.004 - f.tension * 0.012);
    const roll = fx * (f.drop * 0.035 * this.rollSign + f.tension * Math.sin(T * 9) * 0.006);
    const reduce = S.reduceFlash ? 0.25 : 1;
    const flashAmt = Math.min(1, (hit * 0.92 + f.barPulse * 0.025 * f.inDrop * fx) * reduce * S.flashes);
    const P = this.palette.current;
    // near-white with a breath of the palette highlight
    const fc = [0.82 + P[12] * 0.18, 0.82 + P[13] * 0.18, 0.82 + P[14] * 0.18];
    const fm = Math.max(fc[0], fc[1], fc[2]);
    const flash = [fc[0] / fm * flashAmt, fc[1] / fm * flashAmt, fc[2] / fm * flashAmt];

    // the graded bed behind reading-style lyrics eases in and out instead of popping
    this.panelEnv += ((this.lyricsVisible ? 1 : 0) - this.panelEnv) * (1 - Math.exp(-dt / 0.35));

    // --- bloom
    const bloomTex = post.bloom(base, this.lyricsVisible ? this.lyricTex : null, this.lyricStyle === 'edit' ? 0.5 : 0.2, 0.9 - hit * 0.3);
    post.present(base, bloomTex, this.outW, this.outH, {
      uTime: T,
      uBloomAmt: S.bloom * (0.5 + f.intensity * 0.3 + hit * 0.6),
      uExposure: 1.0 + f.inDrop * 0.05 - f.tension * 0.1 + hit * 0.3,
      uShake: shake, uZoom: zoom, uRoll: roll,
      uCA: S.chroma * fx * (0.0012 + f.snare * 0.0035 * (0.3 + f.intensity) + f.drop * 0.006 + hit * 0.01 + f.tension * 0.004),
      uGrain: S.grain * 0.05,
      uVignette: 0.32,
      uGlitch: this.glitchEnv * fx * (S.reduceFlash ? 0.5 : 1),
      uSeed: (this.rand() * 100) | 0,
      uFlash: flash,
      uInvert: this.invertEnv * 0.85,
      uDesat: f.tension * 0.4 * Math.min(1, fx),
      uBars: S.letterbox ? 0.11 : 0,
      uLyric: this.lyricTex,
      uLyricOn: this.lyricsVisible ? 1 : 0,
      uLyricSplit: fx * (f.snare * 0.0012 * f.inDrop + hit * 0.006 + this.glitchEnv * 0.005),
      // poster type glows; reading styles (karaoke list, subtitle line) get a darker bed, less halo
      uLyricGlow: this.lyricStyle === 'edit' ? 0.85 + f.kick * 0.25 * f.inDrop : 0.4,
      uLyricScrim: this.lyricStyle === 'edit' ? 0.55 + f.inDrop * 0.1 : 0.8,
      uLyricPanel: this.lyricStyle === 'karaoke' ? [0.6 * this.panelEnv, 0] : this.lyricStyle === 'minimal' ? [0, 0.5 * this.panelEnv] : [0, 0],
      uLyricGlowColor: [P[9], P[10], P[11]],
      uLyricShake: [shake[0] * 0.6, shake[1] * 0.6],
      uLyricZoom: 1 + fx * (f.kick * 0.012 * f.inDrop + f.drop * 0.04),
    });
  }
}
