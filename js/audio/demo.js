// Procedurally rendered demo track ("Signal", 128 BPM, A minor) so the visualizer can show off
// builds, drops and lyrics without shipping any copyrighted audio. Rendered with OfflineAudioContext.

const BPM = 128;
const BEAT = 60 / BPM;
const BAR = BEAT * 4;
const BARS = 64;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

const PROG = [
  { chord: [57, 60, 64], bass: 33 }, // Am
  { chord: [53, 57, 60], bass: 29 }, // F
  { chord: [55, 60, 64], bass: 36 }, // C
  { chord: [55, 59, 62], bass: 31 }, // G
];
// [eighth index within bar, midi, length in eighths]
const LEAD = [
  [[0, 76, 2], [2, 76, 1], [3, 74, 1], [4, 72, 2], [6, 69, 2]],
  [[0, 72, 2], [2, 72, 1], [3, 74, 1], [4, 76, 2], [6, 72, 2]],
  [[0, 79, 2], [2, 76, 2], [4, 74, 1], [5, 72, 2], [7, 74, 1]],
  [[0, 74, 2], [2, 71, 2], [4, 67, 2], [6, 69, 1], [7, 71, 1]],
];

export const DEMO_META = { title: 'Signal', artist: 'VISUA Demo', album: 'Procedural Sessions' };

export const DEMO_LINES = [
  [8, 'Can you feel it in the air', 0.5],
  [10, 'Every signal turning into light', 0.5],
  [12, 'Hold your breath', 1],
  [14, 'Here it comes', 0.75],
  [16, 'We are the light inside the noise', 0.5],
  [20, 'Every heartbeat paints the sky', 0.5],
  [24, 'We are the light inside the noise', 0.5],
  [28, 'Louder now we come alive', 0.5],
  [32, 'Close your eyes', 1],
  [34, 'Hear the colors move', 1],
  [36, 'Frequencies of me and you', 0.75],
  [40, 'One more time', 1],
  [42, 'Let it go', 1],
  [44, 'We are the light inside the noise', 0.5],
  [48, 'Every heartbeat paints the sky', 0.5],
  [52, 'We are the light inside the noise', 0.5],
  [56, 'Never coming down tonight', 0.5],
];

function fmt(t) {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

// Enhanced LRC with word-level timing (exercises the same parser real files use).
export function demoLRC() {
  const out = [`[ti:${DEMO_META.title}]`, `[ar:${DEMO_META.artist}]`];
  for (const [bar, text, beatsPerWord] of DEMO_LINES) {
    const t0 = bar * BAR;
    const words = text.split(' ');
    let s = `[${fmt(t0)}]`;
    words.forEach((w, i) => { s += `<${fmt(t0 + i * beatsPerWord * BEAT)}>${w} `; });
    const end = t0 + words.length * beatsPerWord * BEAT + BEAT;
    s += `<${fmt(end)}>`;
    out.push(s.trim());
    out.push(`[${fmt(Math.min(end + BEAT, (bar + 2) * BAR - 0.05))}]`);
  }
  return out.join('\n');
}

function noiseBuffer(ctx, seconds) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const b = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = b.getChannelData(0);
  let seed = 1234567;
  for (let i = 0; i < len; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; d[i] = (seed / 4294967296) * 2 - 1; }
  return b;
}

function impulse(ctx, seconds, decay) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const b = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    let seed = 99 + c * 7919;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const n = (seed / 4294967296) * 2 - 1;
      d[i] = n * Math.pow(1 - i / len, decay) * (i < 200 ? i / 200 : 1);
    }
  }
  return b;
}

export async function renderDemo() {
  const sr = 44100;
  const dur = BARS * BAR + 2.5;
  const ctx = new OfflineAudioContext(2, Math.ceil(dur * sr), sr);
  const noise = noiseBuffer(ctx, 2);

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16; comp.knee.value = 8; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.18;
  const master = ctx.createGain(); master.gain.value = 0.72;
  master.connect(comp); comp.connect(ctx.destination);

  const verb = ctx.createConvolver(); verb.buffer = impulse(ctx, 3.2, 3);
  const verbIn = ctx.createGain(); verbIn.gain.value = 0.32;
  verbIn.connect(verb); verb.connect(master);

  const delay = ctx.createDelay(1); delay.delayTime.value = BEAT * 0.75;
  const fb = ctx.createGain(); fb.gain.value = 0.32;
  const delayLP = ctx.createBiquadFilter(); delayLP.type = 'lowpass'; delayLP.frequency.value = 3500;
  delay.connect(delayLP); delayLP.connect(fb); fb.connect(delay);
  const delayOut = ctx.createGain(); delayOut.gain.value = 0.35;
  delayLP.connect(delayOut); delayOut.connect(master); delayOut.connect(verbIn);

  // Sidechain-ducked synth bus.
  const duck = ctx.createGain(); duck.gain.value = 1; duck.connect(master);
  const stereo = (node, pan) => { const p = ctx.createStereoPanner(); p.pan.value = pan; node.connect(p); return p; };

  const env = (g, t, a, peak, d, sustain = 0.0001, hold = 0) => {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    if (hold) g.gain.setValueAtTime(peak, t + a + hold);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0001, sustain), t + a + hold + d);
  };
  const noiseSrc = (t, len, offset = 0) => {
    const s = ctx.createBufferSource(); s.buffer = noise; s.loop = true;
    s.start(t, offset % 1.5); s.stop(t + len); return s;
  };

  function kick(t, v = 1) {
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(170, t); o.frequency.exponentialRampToValueAtTime(46, t + 0.1);
    const g = ctx.createGain(); env(g, t, 0.002, 0.95 * v, 0.42);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + 0.5);
    const c = noiseSrc(t, 0.03); const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2500;
    const cg = ctx.createGain(); env(cg, t, 0.001, 0.25 * v, 0.02);
    c.connect(hp); hp.connect(cg); cg.connect(master);
    duck.gain.setValueAtTime(0.18, t + 0.002);
    duck.gain.setTargetAtTime(1, t + 0.03, 0.075);
  }
  function clap(t, v = 1) {
    const s = noiseSrc(t, 0.4, t * 3.1);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1300; bp.Q.value = 0.9;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    for (let i = 0; i < 3; i++) { g.gain.linearRampToValueAtTime(0.55 * v, t + i * 0.011 + 0.001); g.gain.linearRampToValueAtTime(0.12 * v, t + i * 0.011 + 0.009); }
    g.gain.linearRampToValueAtTime(0.5 * v, t + 0.035);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    s.connect(bp); bp.connect(g); g.connect(master); g.connect(verbIn);
  }
  function snare(t, v = 1) {
    const s = noiseSrc(t, 0.25, t * 7.3);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1900; bp.Q.value = 0.6;
    const g = ctx.createGain(); env(g, t, 0.001, 0.42 * v, 0.14);
    s.connect(bp); bp.connect(g); g.connect(master); g.connect(verbIn);
    const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(230, t); o.frequency.exponentialRampToValueAtTime(160, t + 0.08);
    const og = ctx.createGain(); env(og, t, 0.001, 0.3 * v, 0.09);
    o.connect(og); og.connect(master); o.start(t); o.stop(t + 0.15);
  }
  function hat(t, v = 1, open = false) {
    const s = noiseSrc(t, open ? 0.35 : 0.08, t * 13.7);
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = open ? 7000 : 8500;
    const g = ctx.createGain(); env(g, t, 0.001, (open ? 0.2 : 0.16) * v, open ? 0.26 : 0.045);
    s.connect(hp); hp.connect(g); stereo(g, open ? 0.2 : -0.25).connect(master);
  }
  function bass(t, d, midi, v = 1) {
    const f = mtof(midi);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 6;
    lp.frequency.setValueAtTime(1600, t); lp.frequency.exponentialRampToValueAtTime(240, t + d * 0.9);
    const g = ctx.createGain(); env(g, t, 0.004, 0.42 * v, d, 0.0001);
    for (const det of [-6, 6]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det;
      o.connect(lp); o.start(t); o.stop(t + d + 0.05);
    }
    const sub = ctx.createOscillator(); sub.type = 'sine'; sub.frequency.value = f;
    const sg = ctx.createGain(); env(sg, t, 0.004, 0.5 * v, d, 0.0001);
    sub.connect(sg); sg.connect(duck); sub.start(t); sub.stop(t + d + 0.05);
    lp.connect(g); g.connect(duck);
  }
  function supersaw(t, d, notes, v = 1, cutoff = 5000, toVerb = 0.4) {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = cutoff; lp.Q.value = 0.7;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.11 * v, t + 0.012);
    g.gain.setValueAtTime(0.11 * v, t + Math.max(0.02, d - 0.06));
    g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.12);
    const pans = [-0.75, 0, 0.75].map((pv) => { const p = ctx.createStereoPanner(); p.pan.value = pv; p.connect(lp); return p; });
    notes.forEach((m, ni) => {
      [-17, 0, 17].forEach((det, i) => {
        const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = mtof(m); o.detune.value = det + ni * 0.7;
        o.connect(pans[i]); o.start(t); o.stop(t + d + 0.15);
      });
    });
    lp.connect(g); g.connect(duck);
    if (toVerb) { const s = ctx.createGain(); s.gain.value = toVerb; g.connect(s); s.connect(verbIn); }
  }
  function pad(t, d, notes, v = 1, cutoff = 1400) {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = cutoff;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.07 * v, t + Math.min(0.9, d * 0.4));
    g.gain.setValueAtTime(0.07 * v, t + d * 0.85);
    g.gain.linearRampToValueAtTime(0.0001, t + d + 0.4);
    notes.forEach((m) => {
      for (const [type, det] of [['triangle', -5], ['sawtooth', 5], ['triangle', 1202]]) {
        const o = ctx.createOscillator(); o.type = type; o.frequency.value = mtof(m); o.detune.value = det;
        o.connect(lp); o.start(t); o.stop(t + d + 0.5);
      }
    });
    lp.connect(g); g.connect(master); g.connect(verbIn);
  }
  function pluck(t, midi, v = 1, pan = 0) {
    const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = mtof(midi);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 3;
    lp.frequency.setValueAtTime(4200, t); lp.frequency.exponentialRampToValueAtTime(380, t + 0.18);
    const g = ctx.createGain(); env(g, t, 0.002, 0.11 * v, 0.28);
    o.connect(lp); lp.connect(g); const p = stereo(g, pan); p.connect(duck); p.connect(delay);
    o.start(t); o.stop(t + 0.35);
  }
  function lead(t, d, midi, v = 1) {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3800; lp.Q.value = 2;
    const g = ctx.createGain(); env(g, t, 0.005, 0.12 * v, d, 0.03 * v);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.15);
    for (const det of [-9, 9]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = mtof(midi); o.detune.value = det;
      const vib = ctx.createOscillator(); vib.frequency.value = 5.5; const vg = ctx.createGain(); vg.gain.value = d > 0.4 ? 9 : 0;
      vib.connect(vg); vg.connect(o.detune); vib.start(t); vib.stop(t + d + 0.2);
      o.connect(lp); o.start(t); o.stop(t + d + 0.2);
    }
    lp.connect(g); g.connect(duck); g.connect(delay); g.connect(verbIn);
  }
  function riser(t0, t1, v = 1) {
    const s = noiseSrc(t0, t1 - t0 + 0.05);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.6;
    bp.frequency.setValueAtTime(250, t0); bp.frequency.exponentialRampToValueAtTime(9000, t1);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.38 * v, t1 - 0.02); g.gain.linearRampToValueAtTime(0.0001, t1);
    s.connect(bp); bp.connect(g); g.connect(master); g.connect(verbIn);
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(110, t0); o.frequency.exponentialRampToValueAtTime(1100, t1);
    const og = ctx.createGain(); og.gain.setValueAtTime(0.0001, t0); og.gain.exponentialRampToValueAtTime(0.06 * v, t1 - 0.02); og.gain.linearRampToValueAtTime(0.0001, t1);
    const olp = ctx.createBiquadFilter(); olp.type = 'lowpass'; olp.frequency.value = 4000;
    o.connect(olp); olp.connect(og); og.connect(master); o.start(t0); o.stop(t1 + 0.02);
  }
  function impact(t) {
    const s = noiseSrc(t, 2.5);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(5000, t); lp.frequency.exponentialRampToValueAtTime(200, t + 2);
    const g = ctx.createGain(); env(g, t, 0.002, 0.5, 2.2);
    s.connect(lp); lp.connect(g); g.connect(master); g.connect(verbIn);
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(28, t + 1.2);
    const og = ctx.createGain(); env(og, t, 0.002, 0.7, 1.3);
    o.connect(og); og.connect(master); o.start(t); o.stop(t + 1.4);
  }

  const T = (bar, beat = 0) => bar * BAR + beat * BEAT;

  function scheduleBar(bar) {
    const ch = PROG[bar % 4];
    const inIntro = bar < 8, inBuild1 = bar >= 8 && bar < 16, inDrop1 = bar >= 16 && bar < 32;
    const inBreak = bar >= 32 && bar < 40, inBuild2 = bar >= 40 && bar < 44, inDrop2 = bar >= 44 && bar < 60;
    const inOutro = bar >= 60;
    const inDrop = inDrop1 || inDrop2;

    // Kick
    if (inDrop || (inBuild1 && bar < 15) || (inOutro && bar < 62) || (inIntro && bar >= 4)) {
      for (let b = 0; b < 4; b++) kick(T(bar, b), inIntro ? 0.65 : 1);
    }
    // Clap
    if (inDrop) { clap(T(bar, 1)); clap(T(bar, 3)); }
    // Hats
    if (inDrop || inOutro || (inIntro && bar >= 2) || inBuild1 || (inBreak && bar >= 36)) {
      for (let e = 0; e < 8; e++) {
        const off = e % 2 === 1;
        if (inDrop && off) hat(T(bar, e / 2), 0.9, true);
        else hat(T(bar, e / 2), off ? 0.7 : 0.45);
      }
      if (inDrop2) for (let s = 0; s < 16; s += 2) hat(T(bar, s / 4 + 0.25), 0.35);
    }
    // Bass: rolling offbeat 8ths in drops
    if (inDrop) {
      for (let e = 0; e < 8; e++) {
        if (e % 2 === 0) continue;
        bass(T(bar, e / 2), BEAT * 0.45, ch.bass + (e === 7 && bar % 4 === 3 ? 12 : 0), 1);
      }
      bass(T(bar, 0), BEAT * 0.35, ch.bass, 0.6);
    }
    // Harmony
    if (inIntro) pad(T(bar), BAR, ch.chord, 0.8 + bar * 0.04, 700 + bar * 120);
    if (inBreak) pad(T(bar), BAR, ch.chord.concat([ch.chord[0] + 12]), 1.1, 1700);
    if (inOutro) pad(T(bar), BAR, ch.chord, 1 - (bar - 60) * 0.2, 1200);
    if (inBuild1 || inBuild2) {
      const prog = inBuild1 ? (bar - 8) / 8 : (bar - 40) / 4;
      for (let e = 0; e < 8; e++) supersaw(T(bar, e / 2), BEAT * 0.4, ch.chord, 0.6 + prog * 0.5, 600 + prog * prog * 6000, 0.5);
    }
    if (inDrop) {
      supersaw(T(bar), BAR, ch.chord.concat([ch.chord[1] + 12]), 1, inDrop2 ? 7000 : 5200);
      const motif = LEAD[bar % 4];
      if ((bar - (inDrop1 ? 16 : 44)) >= 4 || inDrop2) {
        for (const [e, m, l] of motif) lead(T(bar, e / 2), l * BEAT / 2 * 0.92, m, inDrop2 ? 1.1 : 0.9);
      }
    }
    // Arp
    if (inBreak || (inIntro && bar >= 4)) {
      const tones = [ch.chord[0] + 12, ch.chord[1] + 12, ch.chord[2] + 12, ch.chord[0] + 24];
      for (let s = 0; s < 16; s++) pluck(T(bar, s / 4), tones[(s * 3) % 4] + (s % 8 === 7 ? 12 : 0), inIntro ? 0.6 : 0.9, (s % 2 ? 0.35 : -0.35));
    }
    // Build snare rolls
    if (inBuild1) {
      const k = bar - 8;
      const div = k < 4 ? 1 : k < 6 ? 2 : k < 7 ? 4 : 8;
      for (let i = 0; i < 4 * div; i++) {
        const tt = T(bar, i / div);
        if (bar === 15 && i / div >= 3.5) continue;
        snare(tt, 0.35 + 0.65 * ((k * 4 * div + i) / (32 * div)));
      }
    }
    if (inBuild2) {
      const k = bar - 40;
      const div = k < 2 ? 2 : k < 3 ? 4 : 8;
      for (let i = 0; i < 4 * div; i++) {
        if (bar === 43 && i / div >= 3.5) continue;
        snare(T(bar, i / div), 0.45 + 0.55 * (k / 4 + i / (16 * div)));
      }
    }
    if (bar === 8) riser(T(8), T(15, 3.5));
    if (bar === 40) riser(T(40), T(43, 3.5), 1.1);
    if (bar === 16 || bar === 44) impact(T(bar));
    if (bar === 32) impact(T(32) - 0.01);

  }

  // Schedule one bar ahead using suspend/resume so the live audio graph stays small
  // (thousands of pre-scheduled nodes make offline rendering crawl).
  scheduleBar(0); scheduleBar(1);
  for (let b = 2; b < BARS; b++) {
    ctx.suspend(Math.max(0.01, (b - 1) * BAR)).then(() => { scheduleBar(b); ctx.resume(); });
  }
  const rendered = await ctx.startRendering();
  return rendered;
}
