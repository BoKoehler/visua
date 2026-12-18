// Real-time feature extraction from the AnalyserNodes.
// Produces a log-frequency spectrum with auto-gain, 6 perceptual bands with per-band AGC,
// spectral-flux onset detection for kick / snare / hats, loudness, brightness and chroma.

import { damp, clamp } from '../gfx/math.js';

export const SPEC_N = 256;
export const WAVE_N = 512;
const F_MIN = 28;
const F_MAX = 16000;

const BAND_DEFS = [
  ['sub', 28, 90],
  ['bass', 90, 250],
  ['lowmid', 250, 800],
  ['mid', 800, 2500],
  ['highmid', 2500, 6000],
  ['high', 6000, 16000],
];

class OnsetDetector {
  constructor(refractory, k = 1.6, minAbs = 0.6) {
    this.mean = 0; this.var = 1; this.last = -1e9; this.refractory = refractory;
    this.k = k; this.minAbs = minAbs; this.prev = 0;
  }
  // returns strength (0 if no onset)
  step(flux, t, dt) {
    const a = damp(0.9, dt);
    const thr = this.mean + this.k * Math.sqrt(this.var) + this.minAbs;
    let hit = 0;
    if (flux > thr && flux > this.prev && t - this.last > this.refractory) {
      hit = clamp((flux - thr) / (thr + 1e-6) + 0.55, 0.5, 1);
      this.last = t;
    }
    const d = flux - this.mean;
    this.mean += a * d;
    this.var += a * (d * d - this.var);
    this.prev = flux;
    return hit;
  }
}

export class Analyzer {
  constructor(engine) {
    this.engine = engine;
    this.ready = false;
    this.spectrum = new Float32Array(SPEC_N);      // smooth, 0..1
    this.spectrumFast = new Float32Array(SPEC_N);  // fast release, 0..1
    this.wave = new Float32Array(WAVE_N);
    this.chroma = new Float32Array(12);
    this.bands = {};
    this.bandPeak = {};
    for (const [name] of BAND_DEFS) { this.bands[name] = 0; this.bandPeak[name] = 0.3; }
    this.peakDb = -40;
    this.loud = 0; this.rms = 0; this.centroid = 0.5; this.flatness = 0;
    this.kick = new OnsetDetector(0.11, 1.5, 0.9);
    this.snare = new OnsetDetector(0.12, 1.7, 0.7);
    this.hat = new OnsetDetector(0.06, 1.6, 0.6);
    this.flux = { kick: 0, snare: 0, hat: 0, all: 0 };
    this.hits = { kick: 0, snare: 0, hat: 0 };
    this.time = 0;
  }

  init() {
    const e = this.engine;
    if (!e.ctx) return;
    const sr = e.ctx.sampleRate;
    this.sr = sr;
    const nSpec = e.analyserSpec.frequencyBinCount;
    const nFast = e.analyserFast.frequencyBinCount;
    this.specDb = new Float32Array(nSpec);
    this.fastDb = new Float32Array(nFast);
    this.prevFastDb = new Float32Array(nFast).fill(-110);
    this.timeData = new Float32Array(e.analyserFast.fftSize);
    const hzSpec = sr / e.analyserSpec.fftSize;
    const hzFast = sr / e.analyserFast.fftSize;

    // Log-frequency mapping for the display spectrum.
    this.map = [];
    const ratio = F_MAX / F_MIN;
    for (let i = 0; i < SPEC_N; i++) {
      const f0 = F_MIN * Math.pow(ratio, i / SPEC_N);
      const f1 = F_MIN * Math.pow(ratio, (i + 1) / SPEC_N);
      const fc = Math.sqrt(f0 * f1);
      const k0 = f0 / hzSpec, k1 = f1 / hzSpec;
      // Pink-ish tilt so the treble isn't visually starved (+3 dB / octave around 1 kHz).
      const tilt = 3.0 * Math.log2(fc / 1000);
      if (k1 - k0 < 1) this.map.push({ interp: true, k: fc / hzSpec, tilt });
      else this.map.push({ interp: false, a: Math.floor(k0), b: Math.min(nSpec - 1, Math.ceil(k1)), tilt });
    }
    this.bandIdx = BAND_DEFS.map(([name, lo, hi]) => {
      const a = Math.max(0, Math.floor(SPEC_N * Math.log(lo / F_MIN) / Math.log(ratio)));
      const b = Math.min(SPEC_N, Math.ceil(SPEC_N * Math.log(hi / F_MIN) / Math.log(ratio)));
      return { name, a, b: Math.max(a + 1, b) };
    });
    const r = (lo, hi) => [Math.max(1, Math.floor(lo / hzFast)), Math.min(nFast - 1, Math.ceil(hi / hzFast))];
    this.fastRanges = {
      kick: [r(35, 140)],
      snare: [r(170, 320), r(1500, 5000)],
      hat: [r(7000, 15000)],
      all: [r(30, 16000)],
    };
    // Chroma bins: 65 Hz .. 2 kHz on the high-resolution analyser.
    this.chromaBins = [];
    for (let k = Math.ceil(65 / hzSpec); k < Math.min(nSpec, 2000 / hzSpec); k++) {
      const f = k * hzSpec;
      const midi = 69 + 12 * Math.log2(f / 440);
      this.chromaBins.push([k, ((Math.round(midi) % 12) + 12) % 12]);
    }
    this.hzSpec = hzSpec;
    this.ready = true;
  }

  _fluxOf(ranges) {
    let s = 0, n = 0;
    const cur = this.fastDb, prev = this.prevFastDb;
    for (const [a, b] of ranges) {
      for (let k = a; k <= b; k++) {
        const c = Math.max(cur[k], -95), p = Math.max(prev[k], -95);
        const d = c - p;
        if (d > 0) s += d;
        n++;
      }
    }
    return n ? s / n : 0;
  }

  update(dt, t) {
    if (!this.ready) this.init();
    if (!this.ready) return;
    this.time = t;
    const e = this.engine;
    e.analyserSpec.getFloatFrequencyData(this.specDb);
    e.analyserFast.getFloatFrequencyData(this.fastDb);
    e.analyserFast.getFloatTimeDomainData(this.timeData);

    // ---- loudness
    let sum = 0, peak = 0;
    const td = this.timeData;
    for (let i = 0; i < td.length; i++) { const v = td[i]; sum += v * v; const a = v < 0 ? -v : v; if (a > peak) peak = a; }
    const rms = Math.sqrt(sum / td.length);
    const db = 20 * Math.log10(rms + 1e-9);
    const loudNow = clamp((db + 50) / 44, 0, 1);
    this.loud += (loudNow - this.loud) * damp(loudNow > this.loud ? 30 : 6, dt);
    this.rms = rms;
    this.silent = rms < 0.0015;

    // ---- waveform (trigger on a rising zero crossing for a stable scope)
    let start = 0;
    for (let i = 1; i < td.length - WAVE_N; i++) { if (td[i - 1] < 0 && td[i] >= 0) { start = i; break; } }
    const scale = 1 / Math.max(0.08, peak);
    for (let i = 0; i < WAVE_N; i++) {
      const v = td[start + i] * scale;
      this.wave[i] += (v - this.wave[i]) * 0.6;
    }

    // ---- display spectrum with AGC
    const sd = this.specDb;
    let frameMax = -200;
    const raw = this._raw || (this._raw = new Float32Array(SPEC_N));
    for (let i = 0; i < SPEC_N; i++) {
      const m = this.map[i];
      let v;
      if (m.interp) {
        const k = m.k, k0 = Math.floor(k), fr = k - k0;
        v = sd[k0] * (1 - fr) + sd[k0 + 1] * fr;
      } else {
        v = -200;
        for (let k = m.a; k <= m.b; k++) if (sd[k] > v) v = sd[k];
      }
      v += m.tilt;
      raw[i] = v;
      if (v > frameMax) frameMax = v;
    }
    // Peak follower: instant attack, slow release, floored so silence stays dark.
    if (frameMax > this.peakDb) this.peakDb = frameMax;
    else this.peakDb += (frameMax - this.peakDb) * damp(0.35, dt);
    const top = Math.max(this.peakDb, -62) + 2;
    const range = 56;
    for (let i = 0; i < SPEC_N; i++) {
      let x = (raw[i] - (top - range)) / range;
      x = x <= 0 ? 0 : x >= 1 ? 1 : x;
      x = x * x * (1.4 - 0.4 * x); // gentle contrast curve
      const s = this.spectrum[i];
      this.spectrum[i] = s + (x - s) * damp(x > s ? 28 : 7, dt);
      const f = this.spectrumFast[i];
      this.spectrumFast[i] = x > f ? x : f + (x - f) * damp(18, dt);
    }

    // ---- bands with per-band AGC
    for (const { name, a, b } of this.bandIdx) {
      let s = 0;
      for (let i = a; i < b; i++) s += this.spectrumFast[i];
      s /= (b - a);
      let pk = this.bandPeak[name];
      pk = s > pk ? pk + (s - pk) * damp(4, dt) : pk + (s - pk) * damp(0.12, dt);
      pk = Math.max(pk, 0.18);
      this.bandPeak[name] = pk;
      const v = clamp(s / pk, 0, 1.25);
      this.bands[name] += (v - this.bands[name]) * damp(v > this.bands[name] ? 35 : 9, dt);
    }

    // ---- centroid & chroma (from the high-res analyser)
    let num = 0, den = 0;
    const lim = Math.min(sd.length, Math.floor(12000 / this.hzSpec));
    for (let k = 2; k < lim; k++) {
      const mag = Math.pow(10, sd[k] / 20);
      num += k * this.hzSpec * mag; den += mag;
    }
    const cHz = den > 0 ? num / den : 1000;
    const c = clamp(Math.log2(cHz / 150) / Math.log2(8000 / 150), 0, 1);
    this.centroid += (c - this.centroid) * damp(4, dt);
    const ch = this._ch || (this._ch = new Float32Array(12));
    ch.fill(0);
    for (const [k, pc] of this.chromaBins) ch[pc] += Math.pow(10, sd[k] / 10);
    let chMax = 1e-12;
    for (let i = 0; i < 12; i++) if (ch[i] > chMax) chMax = ch[i];
    for (let i = 0; i < 12; i++) this.chroma[i] += (ch[i] / chMax - this.chroma[i]) * damp(3, dt);

    // ---- onsets
    const fk = this._fluxOf(this.fastRanges.kick);
    const fs = this._fluxOf(this.fastRanges.snare);
    const fh = this._fluxOf(this.fastRanges.hat);
    const fa = this._fluxOf(this.fastRanges.all);
    this.flux.kick = fk; this.flux.snare = fs; this.flux.hat = fh; this.flux.all = fa;
    const gate = this.silent ? 0 : 1;
    this.hits.kick = gate * this.kick.step(fk, t, dt);
    this.hits.snare = gate * this.snare.step(fs, t, dt);
    this.hits.hat = gate * this.hat.step(fh, t, dt);
    this.prevFastDb.set(this.fastDb);
  }
}
