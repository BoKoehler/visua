// Telemetry HUD: tempo, key, section (with a drop countdown during builds), beat dots, drum hits,
// a mini spectrum and tension / energy meters. Only touches the DOM when a value changes.

import { $ } from './controls.js';

export class Hud {
  constructor() {
    this.bpm = $('bpm'); this.key = $('key'); this.section = $('section');
    this.beats = [...$('beats').children];
    this.beats[0].classList.add('down');
    this.hits = [$('hKick'), $('hSnare'), $('hHat')];
    this.tension = $('tension'); this.energy = $('energy');
    this.spec = $('miniSpec');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.spec.width = 240 * dpr; this.spec.height = 34 * dpr;
    this.sctx = this.spec.getContext('2d');
    this.prev = {};
    this.accent = '#ff3fbf'; this.primary = '#2b6cff';
    this.grad = null;
  }

  _text(el, k, v) { if (this.prev[k] !== v) { this.prev[k] = v; el.textContent = v; } }

  setColors(primary, accent) {
    if (primary === this.primary && accent === this.accent) return;
    this.primary = primary; this.accent = accent; this.grad = null;
  }

  update(f, analysis) {
    // tempo
    let bpm = '—';
    if (f.hasMap && analysis && analysis.hasBeat) bpm = String(Math.round(analysis.bpm));
    else if (f.live && f.bpm) bpm = `~${Math.round(f.bpm)}`;
    this._text(this.bpm, 'bpm', bpm);
    // key
    const k = analysis && analysis.key;
    this._text(this.key, 'key', k ? `${k.short} · ${k.camelot}` : '—');
    // section, with a countdown into the next drop
    let sec = f.idle ? '—' : f.sectionLabel || '—';
    let urgent = false;
    if (analysis && analysis.drops && analysis.drops.length && f.playing) {
      const spb = 60 / (analysis.bpm || 120);
      for (const d of analysis.drops) {
        const dt = d - f.t;
        if (dt > 0 && dt < spb * 16) { const n = Math.ceil(dt / spb); sec = `DROP IN ${n}`; urgent = n <= 4 ? 'urgent' : 'soon'; break; }
        if (dt > 0) break;
      }
    }
    this._text(this.section, 'sec', sec);
    if (this.prev.urgent !== urgent) {
      this.prev.urgent = urgent;
      this.section.classList.toggle('urgent', urgent === 'urgent');
      this.section.classList.toggle('soon', urgent === 'soon');
    }
    // beat dots
    const bi = f.idle ? -1 : ((f.beatInBar | 0) % 4 + 4) % 4;
    if (this.prev.bi !== bi) {
      this.prev.bi = bi;
      this.beats.forEach((b, i) => b.classList.toggle('on', i === bi));
    }
    // drum hits (continuous, CSS custom property)
    const hv = [f.kick, f.snare, f.hat];
    for (let i = 0; i < 3; i++) {
      const q = Math.round(Math.min(1, hv[i]) * 20) / 20;
      if (this.prev['h' + i] !== q) { this.prev['h' + i] = q; this.hits[i].style.setProperty('--p', q); }
    }
    this.tension.style.transform = `scaleX(${Math.min(1, f.tension).toFixed(3)})`;
    this.energy.style.transform = `scaleX(${Math.min(1, f.energy).toFixed(3)})`;
    this._spectrum(f.spectrum);
  }

  _spectrum(s) {
    const g = this.sctx, W = this.spec.width, H = this.spec.height;
    if (!this.grad) {
      this.grad = g.createLinearGradient(0, 0, W, 0);
      this.grad.addColorStop(0, this.primary);
      this.grad.addColorStop(1, this.accent);
    }
    g.clearRect(0, 0, W, H);
    const n = 60, step = W / n, bw = Math.max(1, step * 0.55);
    g.fillStyle = this.grad;
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i / n * s.length), b = Math.floor((i + 1) / n * s.length);
      let v = 0;
      for (let j = a; j < b; j++) v = Math.max(v, s[j]);
      const h = Math.max(1, Math.pow(v, 1.3) * H);
      g.fillRect(i * step, H - h, bw, h);
    }
  }
}
