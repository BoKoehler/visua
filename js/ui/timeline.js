// Timeline: a song-map scrubber. Draws the 3-band waveform (coloured by spectral balance), the
// detected sections as a strip, drop markers, lyric ticks and a glowing playhead. The static parts
// are cached in an offscreen canvas and only re-rendered when data, size or palette change.

const SECTION_ALPHA = { INTRO: 0.22, VERSE: 0.32, BUILD: 0.55, DROP: 1, PEAK: 0.8, BREAK: 0.28, OUTRO: 0.2 };

export function fmtTime(s) {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60), r = Math.floor(s % 60);
  return `${m}:${r < 10 ? '0' : ''}${r}`;
}

function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function css(c, a = 1) { return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`; }

export class Timeline {
  constructor(el, canvas, hoverEl, { onSeek }) {
    this.el = el; this.canvas = canvas; this.hoverEl = hoverEl;
    this.ctx = canvas.getContext('2d');
    this.onSeek = onSeek;
    this.duration = 0; this.analysis = null; this.lines = null;
    this.colors = ['#05060a', '#2b6cff', '#8a3dff', '#ff3fbf', '#e4f4ff'];
    this.colorKey = '';
    this.cache = document.createElement('canvas');
    this.dirty = true;
    this.scrub = null; this.lastSeek = 0;
    this.hoverX = -1;
    this._bind();
    new ResizeObserver(() => { this.dirty = true; }).observe(el);
  }

  setDuration(d) { this.duration = d; this.dirty = true; }
  setAnalysis(a) { this.analysis = a; this.dirty = true; }
  setLyrics(lines) { this.lines = lines; this.dirty = true; }
  setColors(colors) {
    const key = colors.join();
    if (key !== this.colorKey) { this.colorKey = key; this.colors = colors; this.dirty = true; }
  }

  _bind() {
    const toT = (e) => {
      const r = this.el.getBoundingClientRect();
      return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * this.duration;
    };
    this.el.addEventListener('pointerdown', (e) => {
      if (!this.duration) return;
      this.el.setPointerCapture(e.pointerId);
      this.scrub = toT(e);
      this.onSeek(this.scrub); this.lastSeek = performance.now();
    });
    this.el.addEventListener('pointermove', (e) => {
      const r = this.el.getBoundingClientRect();
      this.hoverX = e.clientX - r.left;
      const t = toT(e);
      this._hover(t, this.hoverX, r.width);
      if (this.scrub !== null) {
        this.scrub = t;
        const now = performance.now();
        if (now - this.lastSeek > 90) { this.onSeek(t); this.lastSeek = now; }
      }
    });
    const end = (e) => {
      if (this.scrub === null) return;
      this.onSeek(toT(e));
      this.scrub = null;
    };
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', () => { this.scrub = null; });
    this.el.addEventListener('pointerleave', () => { this.hoverX = -1; });
  }

  _hover(t, x, w) {
    let label = fmtTime(t);
    const a = this.analysis;
    if (a && a.sections) {
      const s = a.sections.find((s2) => t >= s2.start && t < s2.end);
      if (s) label += `  ·  ${s.label}`;
    }
    this.hoverEl.textContent = label;
    this.hoverEl.style.left = `${Math.max(40, Math.min(w - 40, x))}px`;
  }

  _renderStatic(W, H, dpr) {
    const c = this.cache;
    c.width = W; c.height = H * 2; // top half: unplayed, bottom half: played
    const g = c.getContext('2d');
    const a = this.analysis;
    const cols = this.colors.map(hexRgb);
    const low = cols[1], mid = cols[2], high = cols[3], hl = cols[4];
    const stripH = Math.round(4 * dpr), stripY = Math.round(1 * dpr);
    const waveTop = stripY + stripH + Math.round(5 * dpr);
    const waveH = H - waveTop - Math.round(3 * dpr);
    const centerY = waveTop + waveH / 2;

    for (let pass = 0; pass < 2; pass++) {
      const oy = pass * H;
      const played = pass === 1;
      if (a && a.overview) {
        const ov = a.overview;
        const n = ov.n;
        let mx = 1e-9, ml = 1e-9, mm = 1e-9, mh = 1e-9;
        for (let i = 0; i < n; i++) { mx = Math.max(mx, ov.peak[i]); ml = Math.max(ml, ov.low[i]); mm = Math.max(mm, ov.mid[i]); mh = Math.max(mh, ov.high[i]); }
        const step = Math.max(2, Math.round(3 * dpr)), bw = Math.max(1, step - Math.max(1, Math.round(dpr)));
        for (let x = 0; x < W; x += step) {
          const i0 = Math.floor(x / W * n), i1 = Math.max(i0 + 1, Math.floor((x + step) / W * n));
          let p = 0, l = 0, m = 0, h = 0;
          for (let i = i0; i < Math.min(i1, n); i++) { p = Math.max(p, ov.peak[i]); l = Math.max(l, ov.low[i]); m = Math.max(m, ov.mid[i]); h = Math.max(h, ov.high[i]); }
          p /= mx; l /= ml; m /= mm; h /= mh;
          const amp = Math.pow(p, 0.8);
          const hh = Math.max(dpr, amp * waveH * 0.5);
          const tot = l + m + h + 1e-6;
          let col = mix(low, mid, m / tot * 1.4);
          col = mix(col, high, Math.min(1, h / tot * 1.6));
          if (played) col = mix(col, hl, 0.15);
          g.fillStyle = css(col, played ? 0.95 : 0.3);
          g.fillRect(x, oy + centerY - hh, bw, hh * 2);
        }
      } else {
        g.fillStyle = played ? css(mix(low, high, 0.5), 0.9) : 'rgba(255,255,255,0.12)';
        g.fillRect(0, oy + centerY - dpr, W, 2 * dpr);
      }

      // section strip
      if (a && a.sections && this.duration) {
        for (const s of a.sections) {
          const x0 = Math.round(s.start / this.duration * W), x1 = Math.round(s.end / this.duration * W);
          const al = SECTION_ALPHA[s.label] ?? 0.3;
          const col = s.label === 'DROP' || s.label === 'PEAK' ? high : s.label === 'BUILD' ? mid : low;
          g.fillStyle = css(mix(col, [255, 255, 255], 0.1), al * (played ? 1 : 0.55));
          g.fillRect(x0 + dpr, oy + stripY, Math.max(1, x1 - x0 - 2 * dpr), stripH);
        }
        // drop markers
        g.fillStyle = played ? '#fff' : 'rgba(255,255,255,0.6)';
        for (const d of a.drops) {
          const x = d / this.duration * W;
          g.beginPath();
          g.moveTo(x, oy + stripY + stripH + 4.5 * dpr);
          g.lineTo(x - 3 * dpr, oy + stripY + stripH + 0.5 * dpr);
          g.lineTo(x + 3 * dpr, oy + stripY + stripH + 0.5 * dpr);
          g.closePath(); g.fill();
        }
      }
      // lyric ticks
      if (this.lines && this.duration) {
        g.fillStyle = played ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.28)';
        for (const L of this.lines) {
          const x = L.t0 / this.duration * W;
          g.fillRect(x, oy + H - 2 * dpr, Math.max(1, dpr), 2 * dpr);
        }
      }
    }
    this.dirty = false;
  }

  draw(t) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = this.el.getBoundingClientRect();
    const W = Math.max(2, Math.round(r.width * dpr)), H = Math.max(2, Math.round(r.height * dpr));
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; this.dirty = true; }
    if (this.dirty) this._renderStatic(W, H, dpr);
    const g = this.ctx;
    g.clearRect(0, 0, W, H);
    const pt = this.scrub !== null ? this.scrub : t;
    const px = this.duration ? Math.max(0, Math.min(W, pt / this.duration * W)) : 0;
    g.drawImage(this.cache, 0, 0, W, H, 0, 0, W, H);
    if (px > 0) g.drawImage(this.cache, 0, H, px, H, 0, 0, px, H);
    // hover guide
    if (this.hoverX >= 0) {
      g.fillStyle = 'rgba(255,255,255,0.25)';
      g.fillRect(Math.round(this.hoverX * dpr), 0, Math.max(1, dpr), H);
    }
    // playhead
    if (this.duration) {
      const acc = this.colors[3];
      g.save();
      g.shadowColor = acc; g.shadowBlur = 10 * dpr;
      g.fillStyle = '#fff';
      g.fillRect(Math.round(px - dpr), 0, Math.round(2 * dpr), H);
      g.restore();
    }
  }
}
