// Offline whole-song analysis ("song map"), run in a Web Worker.
// Input: mono PCM. Output: tempo, beat grid, downbeats, bars, sections (with BUILD / DROP / BREAK…),
// key (+ Camelot), precise drum / vocal onset times, a loudness curve and a 3-band waveform overview.

const N = 2048;
const TARGET_SR = 22050;

self.onmessage = (ev) => {
  const { id, samples, sampleRate } = ev.data;
  try {
    const result = analyze(samples, sampleRate, (p, stage) => self.postMessage({ id, progress: p, stage }));
    const transfer = [
      result.beats.buffer, result.beatPos.buffer, result.beatBar.buffer, result.drops.buffer,
      result.energy.buffer, result.events.kick.buffer, result.events.snare.buffer,
      result.events.hat.buffer, result.events.vocal.buffer,
      result.events.kickS.buffer, result.events.snareS.buffer, result.events.hatS.buffer,
      result.overview.low.buffer, result.overview.mid.buffer, result.overview.high.buffer, result.overview.peak.buffer,
    ];
    self.postMessage({ id, result }, transfer);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.stack || err) });
  }
};

// ---------- FFT ----------
function makeFFT(n) {
  const levels = Math.log2(n) | 0;
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0, x = i;
    for (let j = 0; j < levels; j++) { r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = -Math.sin(2 * Math.PI * i / n); }
  return function fft(re, im) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const tre = re[l] * cos[k] - im[l] * sin[k];
          const tim = re[l] * sin[k] + im[l] * cos[k];
          re[l] = re[j] - tre; im[l] = im[j] - tim;
          re[j] += tre; im[j] += tim;
        }
      }
    }
  };
}

function percentile(arr, p) {
  const a = Float32Array.from(arr).sort();
  if (!a.length) return 0;
  return a[Math.min(a.length - 1, Math.max(0, Math.floor(p * (a.length - 1))))];
}

function smooth(arr, radius) {
  const out = new Float32Array(arr.length);
  let s = 0, n = 0;
  for (let i = -radius; i < arr.length; i++) {
    if (i + radius < arr.length) { s += arr[i + radius]; n++; }
    if (i - radius - 1 >= 0) { s -= arr[i - radius - 1]; n--; }
    if (i >= 0) out[i] = s / n;
  }
  return out;
}

function peakPick(x, { preMax, postMax, preAvg, postAvg, delta, wait }) {
  const peaks = [];
  let last = -1e9;
  const n = x.length;
  // prefix sums for moving average
  const ps = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) ps[i + 1] = ps[i] + x[i];
  for (let i = 1; i < n - 1; i++) {
    const v = x[i];
    if (i - last < wait) continue;
    let isMax = true;
    for (let j = Math.max(0, i - preMax); j <= Math.min(n - 1, i + postMax); j++) if (x[j] > v) { isMax = false; break; }
    if (!isMax) continue;
    const a = Math.max(0, i - preAvg), b = Math.min(n, i + postAvg + 1);
    const avg = (ps[b] - ps[a]) / (b - a);
    if (v >= avg + delta) { peaks.push(i); last = i; }
  }
  return peaks;
}

const PITCH = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function corr(a, b) {
  let ma = 0, mb = 0;
  for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; }
  ma /= 12; mb /= 12;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return num / Math.sqrt(da * db + 1e-12);
}

function analyze(input, inSr, progress) {
  progress(0.02, 'Resampling');
  // ---- downsample (box filter) ----
  const dec = Math.max(1, Math.round(inSr / TARGET_SR));
  const sr = inSr / dec;
  const len = Math.floor(input.length / dec);
  const pad = N / 2;
  const x = new Float32Array(len + N);
  for (let i = 0; i < len; i++) {
    let s = 0;
    for (let j = 0; j < dec; j++) s += input[i * dec + j];
    x[i + pad] = s / dec;
  }
  const duration = input.length / inSr;
  const hop = 256;
  const fr = sr / hop;
  const nFrames = Math.max(1, Math.floor(len / hop));

  // ---- band layout ----
  const NB = 48;
  const fLo = 30, fHi = Math.min(11000, sr / 2 - 100);
  const binHz = sr / N;
  const bandEdges = [];
  for (let b = 0; b <= NB; b++) bandEdges.push(fLo * Math.pow(fHi / fLo, b / NB));
  const bandBins = [];
  for (let b = 0; b < NB; b++) {
    let a = Math.round(bandEdges[b] / binHz), c = Math.round(bandEdges[b + 1] / binHz);
    if (c <= a) c = a + 1;
    bandBins.push([a, c]);
  }
  const bandCenter = bandEdges.slice(0, NB).map((f, b) => Math.sqrt(f * bandEdges[b + 1]));
  const isKick = bandCenter.map((f) => f >= 35 && f < 135);
  const isSnare = bandCenter.map((f) => (f >= 160 && f < 350) || (f >= 1500 && f < 5500));
  const isHat = bandCenter.map((f) => f >= 6000);
  const isVocal = bandCenter.map((f) => f >= 280 && f < 3200);
  const isLow = bandCenter.map((f) => f < 250);
  const isMid = bandCenter.map((f) => f >= 250 && f < 4000);
  const isHigh = bandCenter.map((f) => f >= 4000);

  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  const fft = makeFFT(N);
  const re = new Float64Array(N), im = new Float64Array(N);

  const logB = new Float32Array(nFrames * NB);
  const bandE = new Float32Array(nFrames * NB);
  const chroma = new Float32Array(nFrames * 12);
  const rms = new Float32Array(nFrames);
  const eLow = new Float32Array(nFrames), eMid = new Float32Array(nFrames), eHigh = new Float32Array(nFrames);
  const fluxAll = new Float32Array(nFrames), fluxKick = new Float32Array(nFrames);
  const fluxSnare = new Float32Array(nFrames), fluxHat = new Float32Array(nFrames), fluxVocal = new Float32Array(nFrames);
  const centroid = new Float32Array(nFrames);

  const chromaMap = new Int8Array(N / 2).fill(-1);
  for (let k = 1; k < N / 2; k++) {
    const f = k * binHz;
    if (f < 55 || f > 2100) continue;
    chromaMap[k] = ((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12;
  }
  const pow = new Float32Array(N / 2);

  for (let fi = 0; fi < nFrames; fi++) {
    const off = fi * hop;
    let s2 = 0;
    for (let i = 0; i < N; i++) { const v = x[off + i]; re[i] = v * win[i]; im[i] = 0; }
    for (let i = pad - hop / 2; i < pad + hop / 2; i++) { const v = x[off + i]; s2 += v * v; }
    rms[fi] = Math.sqrt(s2 / hop);
    fft(re, im);
    let cNum = 0, cDen = 0;
    for (let k = 0; k < N / 2; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      pow[k] = p;
      if (k > 1) { const m = Math.sqrt(p); cNum += m * k * binHz; cDen += m; }
      const pc = chromaMap[k];
      if (pc >= 0) chroma[fi * 12 + pc] += p;
    }
    centroid[fi] = cDen > 0 ? cNum / cDen : 0;
    let lo = 0, mi = 0, hi = 0;
    const base = fi * NB;
    for (let b = 0; b < NB; b++) {
      const [a, c] = bandBins[b];
      let e = 0;
      for (let k = a; k < c; k++) e += pow[k];
      e /= (c - a);
      bandE[base + b] = e;
      if (isLow[b]) lo += e; else if (isMid[b]) mi += e; else if (isHigh[b]) hi += e;
    }
    eLow[fi] = lo; eMid[fi] = mi; eHigh[fi] = hi;
    if ((fi & 1023) === 0) progress(0.05 + 0.55 * fi / nFrames, 'Spectral analysis');
  }

  // Per-band noise floors (30 dB under each band's loud level) so quiet fluctuations can't fake onsets.
  const floors = new Float32Array(NB);
  {
    const tmp = new Float32Array(Math.ceil(nFrames / 4));
    for (let b = 0; b < NB; b++) {
      let n = 0;
      for (let f = 0; f < nFrames; f += 4) tmp[n++] = bandE[f * NB + b];
      floors[b] = percentile(tmp.subarray(0, n), 0.95) * 1e-3 + 1e-10;
    }
  }
  for (let fi = 0; fi < nFrames; fi++) {
    const base = fi * NB, prevBase = (fi - 1) * NB;
    let fa = 0, fk = 0, fs = 0, fh = 0, fv = 0;
    for (let b = 0; b < NB; b++) {
      const lb = 10 * Math.log10(bandE[base + b] + floors[b]);
      logB[base + b] = lb;
      if (fi > 0) {
        const d = lb - logB[prevBase + b];
        if (d > 0) {
          fa += d;
          if (isKick[b]) fk += d;
          if (isSnare[b]) fs += d;
          if (isHat[b]) fh += d;
          if (isVocal[b]) fv += d;
        }
      }
    }
    fluxAll[fi] = fa; fluxKick[fi] = fk; fluxSnare[fi] = fs; fluxHat[fi] = fh; fluxVocal[fi] = fv;
  }

  // Gate flux on silent frames (avoid noise-floor onsets).
  const rmsGate = percentile(rms, 0.5) * 0.08 + 1e-5;
  for (let i = 0; i < nFrames; i++) {
    if (rms[i] < rmsGate) { fluxAll[i] = fluxKick[i] = fluxSnare[i] = fluxHat[i] = fluxVocal[i] = 0; }
  }

  const ONSET_BIAS = 2 * hop / sr; // log-flux on a Hann window peaks early
  const frameT = (f) => f / fr + ONSET_BIAS;
  progress(0.62, 'Tempo');
  // ---- onset envelope (normalized) ----
  const norm = (arr) => {
    const p = percentile(arr, 0.995) || 1;
    const out = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i++) out[i] = Math.min(1.5, arr[i] / p);
    return out;
  };
  const oAll = norm(fluxAll), oKick = norm(fluxKick), oSnare = norm(fluxSnare), oHat = norm(fluxHat), oVocal = norm(fluxVocal);
  // tempo envelope: detrended
  const oMean = smooth(oAll, Math.round(fr * 0.5));
  const env = new Float32Array(nFrames);
  for (let i = 0; i < nFrames; i++) env[i] = Math.max(0, oAll[i] - oMean[i]) + 0.5 * Math.max(0, oKick[i] - 0.1);

  // ---- tempo via autocorrelation + log-normal prior ----
  const minLag = Math.floor(fr * 60 / 200), maxLag = Math.ceil(fr * 60 / 55);
  const ac = new Float64Array(maxLag * 2 + 2);
  const M = Math.min(nFrames, Math.round(fr * 240)); // up to 4 minutes is plenty
  const startA = Math.max(0, Math.floor((nFrames - M) / 2));
  for (let L = minLag; L <= Math.min(maxLag * 2, M - 1); L++) {
    let s = 0;
    for (let i = startA + L; i < startA + M; i++) s += env[i] * env[i - L];
    ac[L] = s / (M - L);
  }
  let bestL = 0, bestS = -1;
  for (let L = minLag; L <= maxLag; L++) {
    const bpm = 60 * fr / L;
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    const s = (ac[L] + 0.5 * (ac[2 * L] || 0) + 0.25 * (ac[Math.round(L / 2)] || 0)) * prior;
    if (s > bestS) { bestS = s; bestL = L; }
  }
  let period = bestL;
  if (bestL > minLag && bestL < maxLag) {
    const a = ac[bestL - 1], b = ac[bestL], c = ac[bestL + 1];
    const den = a - 2 * b + c;
    if (den !== 0) period = bestL + Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den));
  }
  let bpm = 60 * fr / (period || fr * 0.5);

  progress(0.7, 'Beat grid');
  // ---- dynamic-programming beat tracker (Ellis 2007) ----
  let beatsF = [];
  {
    let sd = 0, mean = 0;
    for (let i = 0; i < nFrames; i++) mean += env[i];
    mean /= nFrames;
    for (let i = 0; i < nFrames; i++) sd += (env[i] - mean) ** 2;
    sd = Math.sqrt(sd / nFrames) || 1;
    const P = period;
    const W = Math.round(P);
    const gw = [];
    for (let k = -W; k <= W; k++) gw.push(Math.exp(-0.5 * Math.pow(k * 32 / P, 2)));
    const local = new Float32Array(nFrames);
    for (let i = 0; i < nFrames; i++) {
      let s = 0;
      for (let k = -W; k <= W; k++) { const j = i + k; if (j >= 0 && j < nFrames) s += gw[k + W] * env[j] / sd; }
      local[i] = s;
    }
    const tight = 100;
    const cum = new Float32Array(nFrames);
    const back = new Int32Array(nFrames).fill(-1);
    const wStart = -Math.round(2 * P), wEnd = -Math.round(P / 2);
    const txw = [];
    for (let w = wStart; w <= wEnd; w++) txw.push(-tight * Math.pow(Math.log(-w / P), 2));
    let maxLocal = 0;
    for (let i = 0; i < nFrames; i++) if (local[i] > maxLocal) maxLocal = local[i];
    let firstBeat = true;
    for (let i = 0; i < nFrames; i++) {
      let best = -Infinity, bi = -1;
      for (let w = wStart, k = 0; w <= wEnd; w++, k++) {
        const j = i + w;
        if (j < 0) continue;
        const s = cum[j] + txw[k];
        if (s > best) { best = s; bi = j; }
      }
      if (bi >= 0) { cum[i] = local[i] + best; back[i] = bi; } else { cum[i] = local[i]; }
      if (firstBeat && local[i] < 0.01 * maxLocal) back[i] = -1; else firstBeat = false;
    }
    // last beat: last local max of cum above half the median of maxima
    const maxima = [];
    for (let i = 1; i < nFrames - 1; i++) if (cum[i] >= cum[i - 1] && cum[i] >= cum[i + 1]) maxima.push(i);
    if (maxima.length) {
      const vals = maxima.map((i) => cum[i]).sort((a, b) => a - b);
      const med = vals[vals.length >> 1];
      let last = maxima[maxima.length - 1];
      for (let k = maxima.length - 1; k >= 0; k--) { if (cum[maxima[k]] >= 0.5 * med) { last = maxima[k]; break; } }
      let i = last;
      while (i >= 0) { beatsF.push(i); i = back[i]; }
      beatsF.reverse();
      // trim weak leading/trailing beats
      if (beatsF.length > 4) {
        let ms = 0;
        for (const b of beatsF) ms += local[b] * local[b];
        const thr = 0.5 * Math.sqrt(ms / beatsF.length);
        while (beatsF.length > 4 && local[beatsF[0]] < thr) beatsF.shift();
        while (beatsF.length > 4 && local[beatsF[beatsF.length - 1]] < thr) beatsF.pop();
      }
    }
  }
  let beats = beatsF.map(frameT);
  const hasBeat = beats.length >= 16;
  let gridLocked = false;
  if (hasBeat) {
    // refine tempo from the actual grid (median IBI)
    const ibi = [];
    for (let i = 1; i < beats.length; i++) ibi.push(beats[i] - beats[i - 1]);
    ibi.sort((a, b) => a - b);
    const p0 = ibi[ibi.length >> 1];
    // Least-squares fit of beat index vs time gives sub-frame tempo precision on steady grids.
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    const nB = beats.length;
    for (let i = 0; i < nB; i++) { sx += i; sy += beats[i]; sxx += i * i; sxy += i * beats[i]; }
    const slope = (nB * sxy - sx * sy) / (nB * sxx - sx * sx);
    const pFit = Math.abs(slope - p0) / p0 < 0.03 ? slope : p0;
    bpm = 60 / pFit;
    // Snap to a clean integer tempo when we're within a hair of it (most produced music is).
    if (Math.abs(bpm - Math.round(bpm)) < 0.12) bpm = Math.round(bpm);
    // Regularise steady grids: fit t = t0 + k*p to the tracked beats (robust to inserted / skipped
    // beats in snare rolls); if nearly all beats sit on that ideal grid, use the ideal grid so bar
    // counting never drifts. Tempo-varying (live) music keeps the tracked beats.
    {
      let p = 60 / bpm;
      let cs = 0, sn = 0;
      for (const t of beats) { const ph = 2 * Math.PI * (t / p); cs += Math.cos(ph); sn += Math.sin(ph); }
      let t0 = ((Math.atan2(sn, cs) / (2 * Math.PI)) % 1 + 1) % 1 * p;
      for (let iter = 0; iter < 3; iter++) {
        let ax = 0, ay = 0, axx = 0, axy = 0, n = 0;
        for (const t of beats) {
          const k = Math.round((t - t0) / p);
          if (Math.abs(t - (t0 + k * p)) > 0.2 * p) continue;
          ax += k; ay += t; axx += k * k; axy += k * t; n++;
        }
        if (n < 8) break;
        const sl = (n * axy - ax * ay) / (n * axx - ax * ax);
        if (Math.abs(sl - p) / p > 0.02) break;
        p = sl; t0 = (ay - p * ax) / n;
      }
      let onGrid = 0;
      for (const t of beats) { const k = Math.round((t - t0) / p); if (Math.abs(t - (t0 + k * p)) < 0.035) onGrid++; }
      if (onGrid / beats.length > 0.8) {
        // The tracker can lock onto offbeats (open hats / offbeat bass). Choose the phase whose grid
        // points carry the most kick-band energy: in nearly all popular music the kick marks the beat.
        let bestOff = 0, bestScore = -1;
        for (let c = 0; c < 16; c++) {
          const off = (c / 16) * p;
          let sc = 0;
          for (let t = ((t0 + off) % p); t < duration; t += p) {
            const f = Math.round((t - ONSET_BIAS) * fr);
            let m = 0, ms = 0;
            for (let d = -1; d <= 1; d++) { const j = f + d; if (j >= 0 && j < nFrames) { m = Math.max(m, oKick[j]); ms = Math.max(ms, oSnare[j]); } }
            // Backbeat snares / claps sit on beats, never on the 8th offbeats where bass & hats live.
            sc += m + 1.2 * ms;
          }
          if (sc > bestScore) { bestScore = sc; bestOff = off; }
        }
        t0 = (t0 + bestOff) % p;
        const grid = [];
        for (let t = t0; t < duration; t += p) grid.push(t);
        if (grid[0] > p * 0.75) grid.unshift(Math.max(0, grid[0] - p));
        beats = grid;
        bpm = 60 / p;
        if (Math.abs(bpm - Math.round(bpm)) < 0.12) bpm = Math.round(bpm);
        gridLocked = true;
      }
    }
    // Extend grid to cover intro/outro so the visual clock never stops.
    const p = 60 / bpm;
    if (!gridLocked) {
    const pre = [];
    for (let t = beats[0] - p; t > -p * 0.25; t -= p) pre.unshift(Math.max(0, t));
    const post = [];
    for (let t = beats[beats.length - 1] + p; t < duration; t += p) post.push(t);
    beats = pre.concat(beats, post);
    }
  } else {
    beats = [];
    const p = 60 / bpm;
    for (let t = 0; t < duration; t += p) beats.push(t);
  }

  // ---- per-beat features for downbeat detection ----
  const nb = beats.length;
  const beatFrame = beats.map((t) => Math.min(nFrames - 1, Math.max(0, Math.round(t * fr))));
  const beatChroma = [];
  for (let b = 0; b < nb; b++) {
    const a = beatFrame[b], c = b + 1 < nb ? beatFrame[b + 1] : Math.min(nFrames, a + Math.round(fr * 60 / bpm));
    const v = new Float32Array(12);
    for (let f = a; f < Math.max(a + 1, c); f++) for (let k = 0; k < 12; k++) v[k] += chroma[f * 12 + k];
    let m = 1e-12; for (let k = 0; k < 12; k++) m = Math.max(m, v[k]);
    for (let k = 0; k < 12; k++) v[k] /= m;
    beatChroma.push(v);
  }
  const cosd = (a, b) => { let d = 0, na = 0, nb2 = 0; for (let k = 0; k < 12; k++) { d += a[k] * b[k]; na += a[k] * a[k]; nb2 += b[k] * b[k]; } return 1 - d / Math.sqrt(na * nb2 + 1e-12); };
  const offScore = [0, 0, 0, 0], offN = [0, 0, 0, 0];
  for (let b = 1; b < nb; b++) {
    const f = beatFrame[b];
    let lowOn = 0;
    for (let k = -2; k <= 2; k++) { const j = f + k; if (j >= 0 && j < nFrames) lowOn = Math.max(lowOn, oKick[j]); }
    const s = cosd(beatChroma[b - 1], beatChroma[b]) * 1.2 + lowOn * 0.45 + Math.max(0, (rms[f] - rms[Math.max(0, f - 4)])) * 2;
    offScore[b % 4] += s; offN[b % 4]++;
  }
  let down = 0;
  for (let o = 1; o < 4; o++) if (offScore[o] / (offN[o] || 1) > offScore[down] / (offN[down] || 1)) down = o;
  const beatPos = new Int8Array(nb), beatBar = new Int32Array(nb);
  for (let b = 0; b < nb; b++) {
    beatPos[b] = (((b - down) % 4) + 4) % 4;
    beatBar[b] = Math.floor((b - down) / 4);
  }
  const barStarts = [];
  for (let b = down; b < nb; b += 4) barStarts.push(beats[b]);
  if (!barStarts.length || barStarts[0] > 0.01) barStarts.unshift(0);

  progress(0.8, 'Structure');
  // ---- units for structure: bars (or 2-second blocks for beatless audio) ----
  let units = hasBeat ? barStarts.slice() : [];
  if (!hasBeat) for (let t = 0; t < duration; t += 2) units.push(t);
  units.push(duration);
  const nu = units.length - 1;
  const COARSE = 12;
  const dim = COARSE + 12 + 4;
  const feats = [];
  const uRms = new Float32Array(nu), uLow = new Float32Array(nu), uDens = new Float32Array(nu), uHigh = new Float32Array(nu);
  for (let u = 0; u < nu; u++) {
    const a = Math.min(nFrames - 1, Math.floor(units[u] * fr)), c = Math.min(nFrames, Math.max(a + 1, Math.floor(units[u + 1] * fr)));
    const v = new Float32Array(dim);
    let r = 0, lo = 0, dn = 0, hi = 0;
    for (let f = a; f < c; f++) {
      for (let b = 0; b < NB; b++) v[Math.floor(b * COARSE / NB)] += logB[f * NB + b];
      for (let k = 0; k < 12; k++) v[COARSE + k] += chroma[f * 12 + k];
      r += rms[f]; lo += eLow[f]; dn += oAll[f]; hi += eHigh[f];
    }
    const n = c - a;
    for (let k = 0; k < COARSE; k++) v[k] /= n * (NB / COARSE);
    let cm = 1e-12; for (let k = 0; k < 12; k++) cm = Math.max(cm, v[COARSE + k]);
    for (let k = 0; k < 12; k++) v[COARSE + k] /= cm;
    uRms[u] = 20 * Math.log10(r / n + 1e-6);
    uLow[u] = 10 * Math.log10(lo / n + 1e-10);
    uHigh[u] = 10 * Math.log10(hi / n + 1e-10);
    uDens[u] = dn / n;
    v[COARSE + 12] = uRms[u]; v[COARSE + 13] = uLow[u]; v[COARSE + 14] = uDens[u] * 10; v[COARSE + 15] = uHigh[u];
    feats.push(v);
  }
  // z-normalize dims
  for (let k = 0; k < dim; k++) {
    let m = 0; for (let u = 0; u < nu; u++) m += feats[u][k]; m /= nu || 1;
    let s = 0; for (let u = 0; u < nu; u++) s += (feats[u][k] - m) ** 2; s = Math.sqrt(s / (nu || 1)) || 1;
    for (let u = 0; u < nu; u++) feats[u][k] = (feats[u][k] - m) / s;
  }
  // self-similarity (cosine)
  const S = new Float32Array(nu * nu);
  const nrm = feats.map((v) => Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1);
  for (let i = 0; i < nu; i++) for (let j = i; j < nu; j++) {
    let d = 0; const a = feats[i], b = feats[j];
    for (let k = 0; k < dim; k++) d += a[k] * b[k];
    S[i * nu + j] = S[j * nu + i] = d / (nrm[i] * nrm[j]);
  }
  const Lk = 4;
  const nov = new Float32Array(nu + 1);
  for (let k = 1; k < nu; k++) {
    let s = 0, c = 0;
    for (let i = -Lk; i < Lk; i++) for (let j = -Lk; j < Lk; j++) {
      const a = k + i, b = k + j;
      if (a < 0 || b < 0 || a >= nu || b >= nu) continue;
      const sign = (i < 0) === (j < 0) ? 1 : -1;
      const g = Math.exp(-((i + 0.5) ** 2 + (j + 0.5) ** 2) / (2 * (Lk * 0.6) ** 2));
      s += sign * g * S[a * nu + b]; c += g;
    }
    nov[k] = c ? s / c : 0;
  }
  // energy novelty
  const eNov = new Float32Array(nu + 1);
  for (let k = 1; k < nu; k++) {
    let a = 0, an = 0, b = 0, bn = 0;
    for (let i = Math.max(0, k - 4); i < k; i++) { a += uRms[i] + uLow[i] * 0.5; an++; }
    for (let i = k; i < Math.min(nu, k + 4); i++) { b += uRms[i] + uLow[i] * 0.5; bn++; }
    eNov[k] = Math.abs(b / bn - a / an);
  }
  const nz = (arr) => { let m = 0, s = 0; for (const v of arr) m += v; m /= arr.length; for (const v of arr) s += (v - m) ** 2; s = Math.sqrt(s / arr.length) || 1; return Array.from(arr, (v) => (v - m) / s); };
  const novN = nz(nov), eNovN = nz(eNov);
  const score = novN.map((v, k) => v + 0.9 * eNovN[k] + (hasBeat ? (k % 8 === 0 ? 0.55 : k % 4 === 0 ? 0.3 : 0) : 0));
  const cands = [];
  for (let k = 2; k < nu - 1; k++) {
    let isMax = true;
    for (let j = Math.max(1, k - 2); j <= Math.min(nu - 1, k + 2); j++) if (score[j] > score[k]) isMax = false;
    if (isMax && score[k] > 0.6) cands.push(k);
  }
  cands.sort((a, b) => score[b] - score[a]);
  const minLen = hasBeat ? 4 : 4;
  const maxSections = Math.max(3, Math.round(nu / 6));
  const bounds = [0, nu];
  for (const k of cands) {
    if (bounds.length - 1 >= maxSections) break;
    if (bounds.every((b) => Math.abs(b - k) >= minLen)) bounds.push(k);
  }
  bounds.sort((a, b) => a - b);

  // ---- label sections ----
  const secs = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const a = bounds[i], b = bounds[i + 1];
    let r = 0, lo = 0, dn = 0, hi = 0;
    for (let u = a; u < b; u++) { r += uRms[u]; lo += uLow[u]; dn += uDens[u]; hi += uHigh[u]; }
    const n = b - a;
    const half = Math.max(1, Math.floor(n / 2));
    let r1 = 0, r2 = 0, d1 = 0, d2 = 0;
    for (let u = a; u < a + half; u++) { r1 += uRms[u]; d1 += uDens[u] + uHigh[u] * 0.02; }
    for (let u = a + half; u < b; u++) { r2 += uRms[u]; d2 += uDens[u] + uHigh[u] * 0.02; }
    secs.push({
      start: units[a], end: units[b], u0: a, u1: b,
      rms: r / n, low: lo / n, dens: dn / n, high: hi / n,
      rising: (r2 / Math.max(1, n - half)) - (r1 / half) + ((d2 / Math.max(1, n - half)) - (d1 / half)) * 4,
    });
  }
  // Unit (bar) energy: percentile-normalised loudness, low end, onset density and spectral fullness.
  const pnorm = (arr) => { const lo = percentile(arr, 0.08), hi = percentile(arr, 0.96); return (v) => Math.max(0, Math.min(1.15, (v - lo) / (hi - lo + 1e-6))); };
  const uFull = new Float32Array(nu);
  for (let u = 0; u < nu; u++) {
    const a = Math.min(nFrames - 1, Math.floor(units[u] * fr)), c = Math.min(nFrames, Math.max(a + 1, Math.floor(units[u + 1] * fr)));
    let full = 0, n = 0;
    for (let f = a; f < c; f += 2) {
      let mx = -200; for (let b = 0; b < NB; b++) mx = Math.max(mx, logB[f * NB + b]);
      let act = 0; for (let b = 0; b < NB; b++) if (logB[f * NB + b] > mx - 28) act++;
      full += act / NB; n++;
    }
    uFull[u] = n ? full / n : 0;
  }
  const qR = pnorm(uRms), qL = pnorm(uLow), qD = pnorm(uDens), qF = pnorm(uFull);
  const uEn = new Float32Array(nu);
  for (let u = 0; u < nu; u++) uEn[u] = 0.38 * qR(uRms[u]) + 0.27 * qL(uLow[u]) + 0.17 * qD(uDens[u]) + 0.18 * qF(uFull[u]);
  for (const s of secs) {
    let m = 0, mx = 0;
    for (let u = s.u0; u < s.u1; u++) { m += uEn[u]; mx = Math.max(mx, uEn[u]); }
    m /= (s.u1 - s.u0);
    s.energy = Math.max(0, Math.min(1, 0.75 * m + 0.25 * mx));
  }
  const HI = 0.62, LO = 0.34;
  for (let i = 0; i < secs.length; i++) {
    const s = secs[i], prev = secs[i - 1], next = secs[i + 1];
    if (s.energy >= HI) {
      s.label = !prev || prev.energy <= s.energy - 0.22 ? 'DROP' : 'PEAK';
      if (!prev && i === 0) s.label = 'PEAK';
    } else if (i === 0) s.label = 'INTRO';
    else if (i === secs.length - 1 && prev && prev.energy > s.energy) s.label = 'OUTRO';
    else if (next && next.energy >= HI && next.energy - s.energy > 0.2 && (s.rising > 0 || s.u1 - s.u0 <= 8)) s.label = 'BUILD';
    else if (s.energy < LO || (prev && (prev.label === 'DROP' || prev.label === 'PEAK') && s.energy < prev.energy - 0.25)) s.label = 'BREAK';
    else s.label = 'VERSE';
  }
  // A BUILD must be followed by the impact: make sure the next section is a DROP.
  for (let i = 0; i < secs.length - 1; i++) if (secs[i].label === 'BUILD' && secs[i + 1].label === 'PEAK') secs[i + 1].label = 'DROP';
  // Snap each DROP to the exact bar of the impact: the biggest energy jump within ±1 bar.
  for (let i = 1; i < secs.length; i++) {
    const s = secs[i];
    if (s.label !== 'DROP') continue;
    const prev = secs[i - 1];
    let best = s.u0, bestJ = -1e9;
    for (let u = Math.max(prev.u0 + 1, s.u0 - 1); u <= Math.min(s.u1 - 1, s.u0 + 1); u++) {
      const j = uEn[u] - uEn[u - 1] + (u % 8 === 0 ? 0.04 : u % 4 === 0 ? 0.02 : 0);
      if (j > bestJ) { bestJ = j; best = u; }
    }
    if (best !== s.u0) { s.u0 = best; s.start = units[best]; prev.u1 = best; prev.end = units[best]; }
  }
  const sections = secs.map((s, i) => ({ index: i, start: s.start, end: s.end, label: s.label, energy: +s.energy.toFixed(3) }));
  const drops = new Float32Array(sections.filter((s) => s.label === 'DROP').map((s) => s.start));

  progress(0.9, 'Events');
  // ---- drum / vocal events ----
  const wait = (sec) => Math.max(1, Math.round(sec * fr));
  const pp = (o, delta, w) => peakPick(o, { preMax: 3, postMax: 3, preAvg: Math.round(fr * 0.15), postAvg: Math.round(fr * 0.15), delta, wait: wait(w) });
  const toTimes = (idx) => new Float32Array(idx.map(frameT));
  // Strength of each hit relative to the loudest hits around it (0.25..1) so ghost notes pulse softly.
  const strengths = (o, idx) => {
    const out = new Float32Array(idx.length);
    const W = Math.round(fr * 3);
    for (let i = 0; i < idx.length; i++) {
      let mx = 1e-6;
      for (let j = i; j >= 0 && idx[i] - idx[j] < W; j--) mx = Math.max(mx, o[idx[j]]);
      for (let j = i; j < idx.length && idx[j] - idx[i] < W; j++) mx = Math.max(mx, o[idx[j]]);
      out[i] = Math.max(0.25, Math.min(1, o[idx[i]] / mx));
    }
    return out;
  };
  const kIdx = pp(oKick, 0.16, 0.11), sIdx = pp(oSnare, 0.15, 0.11), hIdx = pp(oHat, 0.13, 0.055), vIdx = pp(oVocal, 0.1, 0.09);
  const kick = toTimes(kIdx), snare = toTimes(sIdx), hat = toTimes(hIdx), vocal = toTimes(vIdx);
  const kickS = strengths(oKick, kIdx), snareS = strengths(oSnare, sIdx), hatS = strengths(oHat, hIdx);

  // ---- key ----
  const totalChroma = new Float64Array(12);
  for (let f = 0; f < nFrames; f++) {
    let m = 1e-12; for (let k = 0; k < 12; k++) m = Math.max(m, chroma[f * 12 + k]);
    const w = rms[f];
    for (let k = 0; k < 12; k++) totalChroma[k] += w * chroma[f * 12 + k] / m;
  }
  let bestKey = { score: -2 };
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const mode of ['major', 'minor']) {
      const prof = mode === 'major' ? KK_MAJ : KK_MIN;
      const rotated = new Array(12);
      for (let k = 0; k < 12; k++) rotated[(k + tonic) % 12] = prof[k];
      const s = corr(totalChroma, rotated);
      if (s > bestKey.score) bestKey = { score: s, tonic, mode };
    }
  }
  const relMajor = bestKey.mode === 'major' ? bestKey.tonic : (bestKey.tonic + 3) % 12;
  const camelotNum = ((relMajor * 7) % 12 + 7) % 12 + 1;
  const key = {
    tonic: bestKey.tonic,
    mode: bestKey.mode,
    name: `${PITCH[bestKey.tonic]} ${bestKey.mode === 'major' ? 'maj' : 'min'}`,
    short: `${PITCH[bestKey.tonic]}${bestKey.mode === 'major' ? '' : 'm'}`,
    camelot: `${camelotNum}${bestKey.mode === 'major' ? 'B' : 'A'}`,
    confidence: +bestKey.score.toFixed(3),
  };

  // ---- loudness curve (20 fps) ----
  const ER = 20;
  const nE = Math.max(1, Math.ceil(duration * ER));
  const energyRaw = new Float32Array(nE);
  for (let i = 0; i < nE; i++) {
    const a = Math.floor(i / ER * fr), c = Math.min(nFrames, Math.floor((i + 1) / ER * fr));
    let s = 0, n = 0;
    for (let f = a; f < c; f++) { s += rms[f]; n++; }
    energyRaw[i] = n ? 20 * Math.log10(s / n + 1e-6) : -120;
  }
  const eSm = smooth(energyRaw, 6);
  const e05 = percentile(eSm, 0.05), e98 = percentile(eSm, 0.98);
  const energy = new Float32Array(nE);
  for (let i = 0; i < nE; i++) energy[i] = Math.max(0, Math.min(1, (eSm[i] - e05) / (e98 - e05 + 1e-6)));

  // ---- 3-band overview for the timeline ----
  const OV = 1600;
  const ovLow = new Float32Array(OV), ovMid = new Float32Array(OV), ovHigh = new Float32Array(OV), ovPeak = new Float32Array(OV);
  for (let i = 0; i < OV; i++) {
    const a = Math.floor(i * nFrames / OV), c = Math.max(a + 1, Math.floor((i + 1) * nFrames / OV));
    let l = 0, m = 0, h = 0, n = 0;
    for (let f = a; f < Math.min(c, nFrames); f++) { l = Math.max(l, eLow[f]); m = Math.max(m, eMid[f]); h = Math.max(h, eHigh[f]); n++; }
    ovLow[i] = Math.sqrt(l); ovMid[i] = Math.sqrt(m); ovHigh[i] = Math.sqrt(h);
    const sa = Math.floor(i * input.length / OV), sc = Math.floor((i + 1) * input.length / OV);
    let pk = 0;
    for (let s = sa; s < sc; s += 4) { const v = Math.abs(input[s]); if (v > pk) pk = v; }
    ovPeak[i] = pk;
  }
  const normOv = (arr) => { const p = percentile(arr, 0.99) || 1; for (let i = 0; i < arr.length; i++) arr[i] = Math.min(1, Math.pow(arr[i] / p, 0.8)); };
  normOv(ovLow); normOv(ovMid); normOv(ovHigh); normOv(ovPeak);

  progress(1, 'Done');
  return {
    duration,
    bpm: +bpm.toFixed(2),
    beats: new Float32Array(beats),
    beatPos, beatBar,
    sections, drops,
    key,
    events: { kick, snare, hat, vocal, kickS, snareS, hatS },
    frameRate: ER,
    energy,
    overview: { n: OV, low: ovLow, mid: ovMid, high: ovHigh, peak: ovPeak },
    hasBeat,
  };
}
