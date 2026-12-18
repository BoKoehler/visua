// The Conductor merges real-time analysis with the offline "song map" (beat grid, sections, drops,
// drum events) into one frame-accurate song state every visual system reads from.

import { SPEC_N, WAVE_N } from './analyzer.js';
import { LiveBeatTracker } from './beat.js';
import { damp, clamp } from '../gfx/math.js';

function upperBound(arr, t) { // first index with arr[i] > t
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= t) lo = m + 1; else hi = m; }
  return lo;
}

export class Conductor {
  constructor(engine, analyzer) {
    this.engine = engine;
    this.analyzer = analyzer;
    this.analysis = null;
    this.live = new LiveBeatTracker();
    this.sensitivity = 1;
    this.lastT = 0;
    this.ptr = { kick: 0, snare: 0, hat: 0, drop: 0 };
    this.lastBeatIdx = -1;
    this.lastBar = -1;
    this.idleT = 0;
    this.loudSlow = 0.3; this.loudFast = 0.3; this.breakTime = 0; this.lastLiveDrop = -100;
    const f = this.f = {
      t: 0, dt: 0.016, playing: false, live: false, idle: true, hasMap: false,
      bass: 0, mid: 0, high: 0, sub: 0, energy: 0, loud: 0, centroid: 0.5,
      kick: 0, snare: 0, hat: 0, kickHit: false, snareHit: false, hatHit: false,
      beat: 0, bar: 0, beatInBar: 0, beatHit: false, downbeat: false, beatPulse: 0, barPulse: 0,
      barIndex: 0, beatIndex: 0, bpm: 120, phraseHit: false,
      section: null, sectionLabel: '—', sectionIndex: -1, sectionProgress: 0, sectionHit: false,
      intensity: 0.3, tension: 0, drop: 0, dropHit: false, inDrop: 0,
      spectrum: new Float32Array(SPEC_N), spectrumFast: new Float32Array(SPEC_N),
      wave: new Float32Array(WAVE_N), chroma: new Float32Array(12),
      bands: { sub: 0, bass: 0, lowmid: 0, mid: 0, highmid: 0, high: 0 },
      key: null,
    };
  }

  setAnalysis(a) {
    this.analysis = a;
    this.f.key = a ? a.key : null;
    this.f.hasMap = !!a;
    this.resync(this.engine.heardTime);
  }

  resync(t) {
    const a = this.analysis;
    if (!a) return;
    this.ptr.kick = upperBound(a.events.kick, t);
    this.ptr.snare = upperBound(a.events.snare, t);
    this.ptr.hat = upperBound(a.events.hat, t);
    this.ptr.drop = upperBound(a.drops, t);
    this.lastBeatIdx = upperBound(a.beats, t) - 1;
    this.lastBar = -1;
    this.lastSection = this._sectionAt(t);
  }

  _sectionAt(t) {
    const s = this.analysis && this.analysis.sections;
    if (!s || !s.length) return -1;
    for (let i = 0; i < s.length; i++) if (t >= s[i].start && t < s[i].end) return i;
    return t < s[0].start ? 0 : s.length - 1;
  }

  _consume(name, arr, t) {
    let n = 0;
    while (this.ptr[name] < arr.length && arr[this.ptr[name]] <= t) { this.ptr[name]++; n++; }
    return n;
  }

  update(dt) {
    const f = this.f;
    const e = this.engine;
    const an = this.analyzer;
    f.dt = dt;
    const active = e.mode === 'file' ? e.playing : e.mode === 'live';
    f.playing = active;
    f.live = e.mode === 'live';
    f.idle = e.mode === 'none' || (e.mode === 'file' && !e.playing && !this.analysis);

    const t = e.mode === 'file' ? e.heardTime : (e.ctx ? e.ctx.currentTime : 0);
    const jumped = e.mode === 'file' && (t < this.lastT - 0.05 || t > this.lastT + 0.75);
    if (jumped) this.resync(t);
    this.prevT = this.lastT;
    this.lastT = t;
    f.t = t;

    f.kickHit = f.snareHit = f.hatHit = f.beatHit = f.downbeat = f.phraseHit = f.dropHit = f.sectionHit = false;
    f.seekHit = jumped && Math.abs(t - this.prevT) > 2;

    if (f.idle) { this._idle(dt); return f; }

    if (active || e.mode === 'file') an.update(dt, t);

    // ---- continuous features
    const sens = this.sensitivity;
    const b = an.bands;
    f.bands = b;
    f.sub = clamp(b.sub * sens, 0, 1.2);
    f.bass = clamp(Math.max(b.sub, b.bass) * sens, 0, 1.2);
    f.mid = clamp((b.lowmid * 0.4 + b.mid * 0.6) * sens, 0, 1.2);
    f.high = clamp((b.highmid * 0.5 + b.high * 0.5) * sens, 0, 1.2);
    f.loud = an.loud;
    f.energy += (clamp(an.loud * 0.6 + f.bass * 0.25 + f.high * 0.15, 0, 1) - f.energy) * damp(6, dt);
    f.centroid = an.centroid;
    f.spectrum.set(an.spectrum);
    f.spectrumFast.set(an.spectrumFast);
    f.wave.set(an.wave);
    f.chroma.set(an.chroma);
    if (!active) { // paused: let everything settle
      for (let i = 0; i < SPEC_N; i++) { f.spectrum[i] *= 1; }
    }

    // ---- decays
    const kd = Math.exp(-dt / 0.14), sd = Math.exp(-dt / 0.12), hd = Math.exp(-dt / 0.07);
    f.kick *= kd; f.snare *= sd; f.hat *= hd;
    f.beatPulse *= Math.exp(-dt / 0.18);
    f.barPulse *= Math.exp(-dt / 0.35);
    f.drop *= Math.exp(-dt / 0.55);

    const a = this.analysis;
    if (e.mode === 'file' && a && active) this._fromMap(t, dt);
    else if (active) this._fromLive(t, dt);
    else { f.tension *= Math.exp(-dt / 0.5); }

    if (f.kickHit) f.kick = Math.max(f.kick, 1);
    if (f.snareHit) f.snare = Math.max(f.snare, 1);
    if (f.hatHit) f.hat = Math.max(f.hat, 0.85);
    if (f.beatHit) f.beatPulse = 1;
    if (f.downbeat) f.barPulse = 1;
    if (f.dropHit) f.drop = 1;
    return f;
  }

  _fromMap(t, dt) {
    const f = this.f, a = this.analysis, an = this.analyzer;
    // Drum events from the offline map (exact timing). Fall back to live detection if the map has none.
    if (this._consume('kick', a.events.kick, t)) f.kickHit = true;
    if (this._consume('snare', a.events.snare, t)) f.snareHit = true;
    if (this._consume('hat', a.events.hat, t)) f.hatHit = true;
    if (!a.events.kick.length && an.hits.kick) f.kickHit = true;
    if (!a.events.snare.length && an.hits.snare) f.snareHit = true;
    if (!a.events.hat.length && an.hits.hat) f.hatHit = true;

    // Beat grid
    const beats = a.beats;
    f.bpm = a.bpm;
    const i = upperBound(beats, t) - 1;
    let phase, beatIdx = i;
    if (i < 0) {
      const p = 60 / a.bpm;
      const d = (beats.length ? beats[0] : 0) - t;
      phase = 1 - ((d / p) % 1);
      beatIdx = -1;
    } else if (i >= beats.length - 1) {
      const p = 60 / a.bpm;
      phase = ((t - beats[beats.length - 1]) / p) % 1;
    } else {
      phase = (t - beats[i]) / (beats[i + 1] - beats[i]);
    }
    f.beat = phase;
    if (beatIdx !== this.lastBeatIdx && beatIdx >= 0) {
      if (beatIdx === this.lastBeatIdx + 1) {
        f.beatHit = true;
        if (a.beatPos[beatIdx] === 0) f.downbeat = true;
      }
      this.lastBeatIdx = beatIdx;
    }
    const pos = beatIdx >= 0 ? a.beatPos[Math.min(beatIdx, a.beatPos.length - 1)] : 0;
    f.beatInBar = pos;
    f.bar = (pos + phase) / 4;
    f.beatIndex = beatIdx;
    f.barIndex = beatIdx >= 0 ? a.beatBar[Math.min(beatIdx, a.beatBar.length - 1)] : 0;
    if (f.downbeat && f.barIndex % 8 === 0) f.phraseHit = true;

    // Sections
    const si = this._sectionAt(t);
    if (si !== this.lastSection) { f.sectionHit = this.lastSection !== undefined; this.lastSection = si; }
    const sec = a.sections[si];
    f.section = sec || null;
    f.sectionIndex = si;
    f.sectionLabel = sec ? sec.label : '—';
    f.sectionProgress = sec ? clamp((t - sec.start) / (sec.end - sec.start), 0, 1) : 0;
    const fi = Math.min(a.energy.length - 1, Math.max(0, Math.floor(t * a.frameRate)));
    const curve = a.energy[fi] || 0;
    const target = sec ? clamp(sec.energy * 0.65 + curve * 0.35, 0, 1) : curve;
    f.intensity += (target - f.intensity) * damp(2.5, dt);
    const isDrop = sec && (sec.label === 'DROP' || sec.label === 'PEAK') ? 1 : 0;
    f.inDrop += (isDrop - f.inDrop) * damp(isDrop ? 8 : 1.5, dt);

    // Build tension: rises across BUILD sections and snaps to zero on the drop.
    let tension = 0;
    if (sec && sec.label === 'BUILD') {
      tension = Math.pow(f.sectionProgress, 1.6);
    } else if (sec && si + 1 < a.sections.length && a.sections[si + 1].label === 'DROP') {
      const remain = a.sections[si + 1].start - t;
      tension = clamp(1 - remain / (8 * 60 / a.bpm), 0, 1) * 0.7;
    }
    f.tension += (tension - f.tension) * damp(tension > f.tension ? 6 : 14, dt);

    if (this._consume('drop', a.drops, t)) f.dropHit = true;
  }

  _fromLive(t, dt) {
    const f = this.f, an = this.analyzer;
    if (an.hits.kick) f.kickHit = true;
    if (an.hits.snare) f.snareHit = true;
    if (an.hits.hat) f.hatHit = true;
    const onset = an.flux.kick * 1.0 + an.flux.snare * 0.6 + an.flux.all * 0.4;
    this.live.push(onset, an.flux.kick, dt);
    const r = this.live.update(dt, t);
    f.bpm = r.bpm;
    f.beat = r.phase;
    f.beatInBar = r.beatInBar;
    f.bar = r.barPhase;
    if (r.beat) { f.beatHit = true; f.beatIndex++; }
    if (r.downbeat) { f.downbeat = true; f.barIndex++; if (f.barIndex % 8 === 0) f.phraseHit = true; }

    // Live structure guess: slow vs fast loudness.
    this.loudSlow += (an.loud - this.loudSlow) * damp(0.12, dt);
    this.loudFast += (an.loud - this.loudFast) * damp(3, dt);
    const ratio = this.loudFast / Math.max(0.05, this.loudSlow);
    if (ratio < 0.7) this.breakTime += dt; else if (ratio > 0.95) this.breakTime = Math.max(0, this.breakTime - dt * 0.5);
    let tension = 0;
    if (this.breakTime > 2) tension = clamp((f.high - 0.3) * 1.5 + this.breakTime / 16, 0, 1);
    f.tension += (tension - f.tension) * damp(3, dt);
    if (this.breakTime > 3 && f.kickHit && ratio > 1.05 && t - this.lastLiveDrop > 10) {
      f.dropHit = true; this.lastLiveDrop = t; this.breakTime = 0;
    }
    const intensity = clamp(this.loudSlow * 0.5 + this.loudFast * 0.6, 0, 1);
    f.intensity += (intensity - f.intensity) * damp(1.5, dt);
    const dropish = ratio > 1.0 && this.loudFast > 0.55 ? 1 : 0;
    f.inDrop += (dropish - f.inDrop) * damp(dropish ? 2 : 0.6, dt);
    f.sectionLabel = f.tension > 0.4 ? 'BUILD' : f.inDrop > 0.6 ? 'PEAK' : this.breakTime > 2 ? 'BREAK' : 'LIVE';
  }

  // Ambient synthetic signal so the landing screen breathes.
  _idle(dt) {
    const f = this.f;
    this.idleT += dt;
    const T = this.idleT;
    const bpm = 84;
    const ph = (T * bpm / 60);
    const newBeat = Math.floor(ph);
    f.beat = ph % 1;
    if (newBeat !== this._idleBeat) {
      this._idleBeat = newBeat;
      f.beatHit = true;
      f.beatPulse = 0.5;
      f.beatInBar = newBeat % 4;
      if (f.beatInBar === 0) { f.downbeat = true; f.barPulse = 0.5; }
    }
    f.bar = ((newBeat % 4) + f.beat) / 4;
    f.bpm = bpm;
    f.beatPulse *= Math.exp(-dt / 0.3);
    f.barPulse *= Math.exp(-dt / 0.5);
    f.kick *= Math.exp(-dt / 0.2);
    f.snare *= Math.exp(-dt / 0.2);
    f.hat *= Math.exp(-dt / 0.1);
    f.drop *= Math.exp(-dt / 0.5);
    const breathe = 0.5 + 0.5 * Math.sin(T * 0.6);
    f.bass = 0.18 + 0.12 * Math.exp(-f.beat * 5) + 0.05 * breathe;
    f.sub = f.bass;
    f.mid = 0.15 + 0.08 * Math.sin(T * 0.9 + 1);
    f.high = 0.1 + 0.05 * Math.sin(T * 1.3 + 2);
    f.energy = 0.2 + 0.08 * breathe;
    f.loud = 0.2;
    f.intensity += (0.22 - f.intensity) * damp(1, dt);
    f.tension *= 0.95;
    f.inDrop *= 0.95;
    f.centroid = 0.45;
    for (let i = 0; i < SPEC_N; i++) {
      const x = i / SPEC_N;
      const v = 0.32 * Math.exp(-x * 2.6) * (0.75 + 0.25 * Math.exp(-f.beat * 4))
        + 0.12 * (0.5 + 0.5 * Math.sin(x * 17 + T * 1.3)) * (0.5 + 0.5 * Math.sin(x * 5.3 - T * 0.7))
        + 0.05 * Math.sin(x * 41 + T * 2.1) * Math.sin(T * 0.37 + x * 3);
      const s = Math.max(0, v) * (1 - x * 0.5);
      f.spectrum[i] += (s - f.spectrum[i]) * damp(6, dt);
      f.spectrumFast[i] = f.spectrum[i];
    }
    for (let i = 0; i < WAVE_N; i++) {
      const x = i / WAVE_N;
      f.wave[i] = 0.35 * Math.sin(x * TAU2 * 3 + T * 2) * Math.sin(x * Math.PI) + 0.1 * Math.sin(x * TAU2 * 11 - T * 3);
    }
    f.sectionLabel = 'IDLE';
  }
}
const TAU2 = Math.PI * 2;
