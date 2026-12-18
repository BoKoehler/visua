// Real-time tempo + phase tracker for live input (mic / tab capture), where no offline analysis exists.
// Onset envelope resampled to 100 Hz -> windowed autocorrelation with a log-tempo prior ->
// comb-filter phase search -> PLL that keeps the beat phase continuous.

const RATE = 100;
const LEN = 800; // 8 s of envelope

export class LiveBeatTracker {
  constructor() {
    this.env = new Float32Array(LEN);
    this.low = new Float32Array(LEN);
    this.w = 0;           // write index
    this.samples = 0;
    this.acc = 0; this.accLow = 0; this.accT = 0;
    this.bpm = 120;
    this.confidence = 0;
    this.phase = 0;       // 0..1 continuous
    this.beatCount = 0;
    this.lastEstimate = 0;
    this.candidate = 0; this.candidateHits = 0;
    this.posEnergy = new Float32Array(4);
    this.downOffset = 0;
  }

  push(onset, low, dt) {
    this.acc = Math.max(this.acc, onset);
    this.accLow = Math.max(this.accLow, low);
    this.accT += dt;
    while (this.accT >= 1 / RATE) {
      this.accT -= 1 / RATE;
      this.env[this.w] = this.acc;
      this.low[this.w] = this.accLow;
      this.w = (this.w + 1) % LEN;
      this.samples++;
      this.acc *= 0.5; this.accLow *= 0.5;
    }
  }

  _get(buf, ago) { return buf[(this.w - 1 - ago + LEN * 4) % LEN]; }

  _estimate() {
    const n = Math.min(this.samples, 600);
    if (n < 300) return;
    // mean-removed copy, newest last
    const x = this._x || (this._x = new Float32Array(600));
    let mean = 0;
    for (let i = 0; i < n; i++) { const v = this._get(this.env, n - 1 - i); x[i] = v; mean += v; }
    mean /= n;
    let energy = 0;
    for (let i = 0; i < n; i++) { x[i] -= mean; energy += x[i] * x[i]; }
    if (energy < 1e-6) { this.confidence *= 0.9; return; }
    const minLag = Math.floor(RATE * 60 / 190), maxLag = Math.ceil(RATE * 60 / 62);
    const ac = this._ac || (this._ac = new Float32Array(maxLag * 2 + 4));
    for (let L = minLag; L <= Math.min(maxLag * 2 + 2, n - 1); L++) {
      let s = 0;
      for (let i = L; i < n; i++) s += x[i] * x[i - L];
      ac[L] = s / (n - L);
    }
    let best = -1, bestL = 0;
    for (let L = minLag; L <= maxLag; L++) {
      const bpm = 60 * RATE / L;
      const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 122) / 0.75, 2));
      const harm = ac[L] + 0.5 * (ac[2 * L] || 0);
      const s = harm * prior;
      if (s > best) { best = s; bestL = L; }
    }
    if (!bestL) return;
    // parabolic refinement
    const a = ac[bestL - 1] || 0, b = ac[bestL], c = ac[bestL + 1] || 0;
    const den = a - 2 * b + c;
    const off = den !== 0 ? 0.5 * (a - c) / den : 0;
    const L = bestL + Math.max(-0.5, Math.min(0.5, off));
    const bpm = 60 * RATE / L;
    const conf = Math.max(0, Math.min(1, b / (energy / n) ));
    if (Math.abs(bpm - this.bpm) / this.bpm < 0.04) {
      this.bpm += (bpm - this.bpm) * 0.3;
      this.candidateHits = 0;
    } else if (Math.abs(bpm - this.candidate) / bpm < 0.04) {
      if (++this.candidateHits >= 2 || this.confidence < 0.15) { this.bpm = bpm; this.candidateHits = 0; }
    } else {
      this.candidate = bpm; this.candidateHits = 1;
      if (this.confidence < 0.1) this.bpm = bpm;
    }
    this.confidence += (conf - this.confidence) * 0.3;

    // phase: comb over recent envelope
    const P = 60 * RATE / this.bpm;
    let bestPh = 0, bestScore = -1;
    const steps = Math.floor(P);
    for (let ph = 0; ph < steps; ph++) {
      let s = 0, w = 1;
      for (let k = 0; k < 8; k++) {
        const ago = Math.round(ph + k * P);
        if (ago >= n) break;
        s += w * (this._get(this.env, ago) + 0.5 * this._get(this.env, Math.max(0, ago - 1)) + 0.5 * this._get(this.env, ago + 1));
        w *= 0.85;
      }
      if (s > bestScore) { bestScore = s; bestPh = ph; }
    }
    // measured phase "now": last beat was bestPh samples ago
    const measured = (bestPh / P) % 1;
    let err = measured - this.phase;
    if (err > 0.5) err -= 1; if (err < -0.5) err += 1;
    this.phase += err * 0.35;
    if (this.phase < 0) this.phase += 1;
    if (this.phase >= 1) this.phase -= 1;
  }

  update(dt, t) {
    if (t - this.lastEstimate > 0.5) { this.lastEstimate = t; this._estimate(); }
    const prev = this.phase;
    this.phase += dt * this.bpm / 60;
    let beat = false;
    if (this.phase >= 1) {
      this.phase -= 1;
      this.beatCount++;
      beat = true;
      // track which beat slot has the most low-end -> downbeat guess
      const pos = this.beatCount % 4;
      let lowE = 0;
      for (let i = 0; i < 6; i++) lowE += this._get(this.low, i);
      for (let i = 0; i < 4; i++) this.posEnergy[i] *= 0.97;
      this.posEnergy[pos] += lowE;
      let bi = 0;
      for (let i = 1; i < 4; i++) if (this.posEnergy[i] > this.posEnergy[bi]) bi = i;
      this.downOffset = bi;
    }
    void prev;
    const beatInBar = ((this.beatCount - this.downOffset) % 4 + 4) % 4;
    return {
      beat,
      phase: this.phase,
      beatInBar,
      barPhase: (beatInBar + this.phase) / 4,
      downbeat: beat && beatInBar === 0,
      bpm: this.bpm,
      confidence: this.confidence,
    };
  }
}
