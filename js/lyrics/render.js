// Lyric layer, drawn with Canvas2D into a texture that the GPU composites *inside* the camera
// (so text glows, shakes, RGB-splits and zoom-punches with the edit).
//   EDIT     — kinetic poster typography: rows scale-justified to a common width, words slam in as
//              they are sung (overshoot + blur-in + impact echo), key words in the accent colour.
//   KARAOKE  — Apple-Music-grade: soft word-fill sweep, held notes lift and glow, depth-of-field
//              on neighbouring lines, spring scrolling, breathing dots in instrumentals.
//   MINIMAL  — single clean line, lower third.

import { clamp } from '../gfx/math.js';

export const LYRIC_FONTS = {
  anton: { label: 'Impact', family: 'Anton', weight: 400, style: 'normal', upper: true, leading: 0.92 },
  unbounded: { label: 'Wide', family: 'Unbounded', weight: 800, style: 'normal', upper: true, leading: 1.02 },
  serif: { label: 'Serif', family: 'Instrument Serif', weight: 400, style: 'italic', upper: false, leading: 0.98 },
  geist: { label: 'Clean', family: 'Geist', weight: 700, style: 'normal', upper: false, leading: 1.02 },
};

const easeOutBack = (x) => { const c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
const easeOutCubic = (x) => 1 - Math.pow(1 - x, 3);
const easeOutExpo = (x) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x));
const EXIT = 0.32;

export class LyricRenderer {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 2; this.canvas.height = 2;
    this.ctx = this.canvas.getContext('2d');
    this.lines = [];
    this.style = 'edit';
    this.font = 'anton';
    this.size = 1;
    this.enabled = true;
    this.cache = new Map();
    this.scroll = 0; this.scrollV = 0;
    this.accent = '#ff3fbf';
    this.accent2 = '#8a3dff';
    this.card = null;
    this.drewLast = false;
    this.supportsFilter = 'filter' in this.ctx;
    this.supportsSpacing = 'letterSpacing' in this.ctx;
  }

  setLines(lines) { this.lines = lines || []; this.cache.clear(); this.scroll = -1; }
  setStyle(s) { this.style = s; this.cache.clear(); this.scroll = -1; }
  setFont(f) { if (LYRIC_FONTS[f]) { this.font = f; this.cache.clear(); } }
  setSize(s) { this.size = s; this.cache.clear(); }
  setColors(accent, accent2) { this.accent = accent; this.accent2 = accent2; }
  setTitleCard(card) { this.card = card; }
  invalidate() { this.cache.clear(); }

  resize(w, h) {
    // Cap the lyric layer around 1080p worth of pixels; it is upsampled with linear filtering.
    const s = Math.min(1, Math.sqrt((1920 * 1080) / (w * h)));
    const W = Math.max(2, Math.round(w * s)), H = Math.max(2, Math.round(h * s));
    if (W !== this.canvas.width || H !== this.canvas.height) {
      this.canvas.width = W; this.canvas.height = H;
      this.cache.clear();
    }
  }

  _font(size, F = LYRIC_FONTS[this.font]) { return `${F.style} ${F.weight} ${Math.max(1, size).toFixed(1)}px "${F.family}", "Geist", system-ui, sans-serif`; }

  _activeIndex(t) {
    const L = this.lines;
    let lo = 0, hi = L.length - 1, ans = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (L[m].t0 - 0.08 <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans;
  }

  // Merge syllable tokens into visual words.
  _visualWords(line, upper) {
    const out = [];
    let cur = null;
    for (const tok of line.words) {
      if (!cur) { cur = { text: '', toks: [], held: false, key: false }; out.push(cur); }
      cur.text += tok.text;
      cur.toks.push(tok);
      cur.held = cur.held || tok.held;
      cur.key = cur.key || tok.key;
      if (tok.space) cur = null;
    }
    for (const w of out) {
      w.t0 = w.toks[0].t0; w.t1 = w.toks[w.toks.length - 1].t1;
      if (upper) w.text = w.text.toUpperCase();
    }
    return out;
  }

  _layoutEdit(line) {
    const key = 'e' + line.index;
    if (this.cache.has(key)) return this.cache.get(key);
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    const F = LYRIC_FONTS[this.font];
    const portrait = H > W * 1.1;
    const words = this._visualWords(line, F.upper);
    const lens = words.map((w) => w.text.length);
    const chars = lens.reduce((a, b) => a + b, 0) + words.length - 1;
    const perRow = portrait ? 10 : (F.family === 'Unbounded' ? 11 : 14);
    let R = clamp(Math.round(chars / perRow), 1, 4);
    R = Math.min(R, words.length);
    // balanced partition (DP over contiguous rows)
    const n = words.length, target = chars / R;
    const pre = [0]; for (let i = 0; i < n; i++) pre.push(pre[i] + lens[i] + (i ? 1 : 0));
    const cost = (i, j) => { const l = pre[j] - pre[i] - (i ? 1 : 0); return (l - target) ** 2; };
    const dp = Array.from({ length: R + 1 }, () => new Array(n + 1).fill(Infinity));
    const bk = Array.from({ length: R + 1 }, () => new Array(n + 1).fill(0));
    dp[0][0] = 0;
    for (let r = 1; r <= R; r++) for (let j = r; j <= n; j++) for (let i = r - 1; i < j; i++) {
      const c = dp[r - 1][i] + cost(i, j);
      if (c < dp[r][j]) { dp[r][j] = c; bk[r][j] = i; }
    }
    const cuts = [n];
    for (let r = R, j = n; r > 0; r--) { j = bk[r][j]; cuts.unshift(j); }
    const targetW = W * (portrait ? 0.86 : 0.64) * this.size;
    const maxFont = H * (portrait ? 0.14 : 0.21) * this.size, minFont = H * 0.05 * this.size;
    const rows = [];
    for (let r = 0; r < R; r++) {
      const ws = words.slice(cuts[r], cuts[r + 1]);
      ctx.font = this._font(100, F);
      const text = ws.map((w) => w.text).join(' ');
      const w100 = ctx.measureText(text).width || 1;
      const size = clamp(100 * targetW / w100, minFont, maxFont);
      rows.push({ ws, size });
    }
    let total = rows.reduce((a, r) => a + r.size * F.leading, 0);
    const maxH = H * (portrait ? 0.5 : 0.62);
    const k = total > maxH ? maxH / total : 1;
    total *= k;
    let y = H * 0.5 - total / 2;
    const placed = [];
    for (const row of rows) {
      const size = row.size * k;
      ctx.font = this._font(size, F);
      const space = ctx.measureText(' ').width;
      const widths = row.ws.map((w) => ctx.measureText(w.text).width);
      const rw = widths.reduce((a, b) => a + b, 0) + space * (row.ws.length - 1);
      let x = W / 2 - rw / 2;
      const baseline = y + size * F.leading * 0.86;
      row.ws.forEach((w, i) => {
        placed.push({ ...w, x, y: baseline, w: widths[i], size, cx: x + widths[i] / 2, cy: baseline - size * 0.36 });
        x += widths[i] + space;
      });
      y += size * F.leading;
    }
    const variant = line.index % 4;
    const lay = { words: placed, angle: [0, -0.022, 0.018, 0][variant], exit: line.index % 3, enter: [0, 1, 0, 2][line.index % 4] };
    this.cache.set(key, lay);
    return lay;
  }

  _wrap(words, maxW, font) {
    const ctx = this.ctx;
    ctx.font = font;
    const space = ctx.measureText(' ').width;
    const rows = [];
    let row = [], rw = 0;
    for (const w of words) {
      const ww = ctx.measureText(w.text).width;
      if (row.length && rw + space + ww > maxW) { rows.push({ words: row, width: rw }); row = []; rw = 0; }
      w.w = ww;
      rw += (row.length ? space : 0) + ww;
      row.push(w);
    }
    if (row.length) rows.push({ words: row, width: rw });
    return { rows, space };
  }

  _layoutKaraoke(line) {
    const key = 'k' + line.index;
    if (this.cache.has(key)) return this.cache.get(key);
    const W = this.canvas.width, H = this.canvas.height;
    const portrait = H > W * 1.1;
    const size = H * (portrait ? 0.036 : 0.056) * this.size;
    const F = { family: 'Geist', weight: 700, style: 'normal' };
    const font = this._font(size, F);
    const words = this._visualWords(line, false);
    const { rows, space } = this._wrap(words, W * (portrait ? 0.84 : 0.62), font);
    const lh = size * 1.18;
    const lay = { rows, space, size, font, lh, height: rows.length * lh };
    this.cache.set(key, lay);
    return lay;
  }

  draw(t, f) {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    const hasLines = this.enabled && this.lines.length;
    const showCard = this.card && t >= this.card.t0 && t < this.card.t0 + 4.2 && (!hasLines || this.lines[0].t0 > t + 0.6);
    if (!hasLines && !showCard) {
      if (this.drewLast) { ctx.clearRect(0, 0, W, H); this.drewLast = false; }
      return false;
    }
    ctx.clearRect(0, 0, W, H);
    ctx.textBaseline = 'alphabetic';
    let drew = false;
    if (showCard) drew = this._drawCard(t) || drew;
    if (hasLines) {
      if (this.style === 'karaoke') drew = this._drawKaraoke(t, f) || drew;
      else if (this.style === 'minimal') drew = this._drawMinimal(t, f) || drew;
      else drew = this._drawEdit(t, f) || drew;
    }
    if (this.supportsFilter) ctx.filter = 'none';
    this.drewLast = drew;
    return drew;
  }

  _drawCard(t) {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    const c = this.card;
    const a = t - c.t0;
    const inP = easeOutCubic(clamp(a / 0.9, 0, 1));
    const out = clamp((a - 3.3) / 0.9, 0, 1);
    const alpha = inP * (1 - out);
    if (alpha <= 0.001) return false;
    const portrait = H > W * 1.1;
    const F = LYRIC_FONTS.unbounded;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.textAlign = 'center';
    const ts = H * (portrait ? 0.05 : 0.075);
    ctx.font = this._font(ts, F);
    let title = c.title.toUpperCase();
    while (ctx.measureText(title).width > W * 0.86 && title.length > 4) title = title.slice(0, -2) + '…';
    const blur = (1 - inP) * 14 + out * 10;
    if (this.supportsFilter) ctx.filter = blur > 0.3 ? `blur(${blur.toFixed(1)}px)` : 'none';
    const spread = 1 + (1 - inP) * 0.25 + out * 0.1;
    ctx.translate(W / 2, H * 0.5);
    ctx.scale(spread, spread);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(title, 0, ts * 0.32);
    if (c.artist) {
      ctx.font = this._font(ts * 0.3, LYRIC_FONTS.geist);
      ctx.fillStyle = this.accent;
      if ('letterSpacing' in ctx) ctx.letterSpacing = `${(ts * 0.3 * 0.35).toFixed(1)}px`;
      ctx.fillText(c.artist.toUpperCase(), 0, -ts * 0.78);
      if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    }
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillRect(-ts * 0.6 * inP, ts * 0.75, ts * 1.2 * inP, Math.max(1, ts * 0.025));
    ctx.restore();
    return true;
  }

  _drawEdit(t, f) {
    const ctx = this.ctx, H = this.canvas.height, W = this.canvas.width;
    const idx = this._activeIndex(t);
    let drew = false;
    const F = LYRIC_FONTS[this.font];
    // previous line may still be exiting while the next enters
    for (const i of [idx - 1, idx]) {
      if (i < 0) continue;
      const L = this.lines[i];
      const exitT = t - L.end;
      if (exitT > EXIT || t < L.t0 - 0.1) continue;
      const lay = this._layoutEdit(L);
      const q = clamp(exitT / EXIT, 0, 1);
      const qe = q * q;
      ctx.save();
      ctx.translate(W / 2, H / 2);
      ctx.rotate(lay.angle);
      const bounce = 1 + (f.kick || 0) * 0.03 * (0.3 + (f.inDrop || 0));
      let sc = bounce;
      if (lay.exit === 0) sc *= 1 + qe * 0.35;
      else if (lay.exit === 2) sc *= 1 - qe * 0.18;
      ctx.scale(sc, sc);
      ctx.translate(-W / 2, -H / 2 + (lay.exit === 1 ? -qe * H * 0.08 : 0));
      // entrance grammar varies per line, like an editor would: SLAM (overshoot + blur + echo),
      // MASK (each word rises out from behind a hard matte) and TRACK (letter-spacing collapses).
      // Drops always slam.
      const mode = (f.inDrop || 0) > 0.6 ? 0 : lay.enter;
      for (const w of lay.words) {
        const age = t - (w.t0 - 0.05);
        if (age < 0) continue;
        const active = t >= w.t0 && t < w.t1;
        const dur = mode === 0 ? 0.18 : mode === 1 ? 0.26 : 0.34;
        const p = clamp(age / dur, 0, 1);
        const e = mode === 0 ? easeOutBack(p) : easeOutExpo(p);
        let s = mode === 0 ? 1.5 - 0.5 * e : 1;
        if (active) s *= 1 + (f.kick || 0) * 0.05;
        let alpha = (mode === 1 ? Math.min(1, p * 4) : Math.min(1, p * 1.8)) * (1 - qe);
        if (!active && t >= w.t1) alpha *= 0.92;
        if (alpha <= 0.002) continue;
        const blur = (mode === 0 ? (1 - p) * H * 0.012 : mode === 2 ? (1 - p) * H * 0.005 : 0) + q * H * 0.014;
        ctx.save();
        ctx.translate(w.cx, w.cy + (mode === 0 ? (1 - e) * w.size * 0.12 : 0));
        ctx.scale(s, s);
        ctx.font = this._font(w.size, F);
        ctx.textAlign = 'center';
        if (this.supportsFilter) ctx.filter = blur > 0.4 ? `blur(${blur.toFixed(1)}px)` : 'none';
        ctx.globalAlpha = alpha;
        if (w.key) {
          const g = ctx.createLinearGradient(-w.w / 2, -w.size * 0.5, w.w / 2, w.size * 0.3);
          g.addColorStop(0, this.accent); g.addColorStop(1, this.accent2);
          ctx.fillStyle = g;
        } else ctx.fillStyle = '#ffffff';
        let dy = 0;
        if (mode === 1 && p < 1) {
          ctx.beginPath();
          ctx.rect(-w.w * 0.6 - w.size * 0.1, -w.size * 0.62, w.w * 1.2 + w.size * 0.2, w.size * 1.3);
          ctx.clip();
          dy = (1 - e) * w.size * 1.25;
        }
        const track = mode === 2 && p < 1 && this.supportsSpacing;
        if (track) ctx.letterSpacing = `${((1 - e) * w.size * 0.32).toFixed(1)}px`;
        ctx.fillText(w.text, 0, w.size * 0.36 + dy);
        if (track) ctx.letterSpacing = '0px';
        // impact echo: an outline that bursts out of the word as it lands
        if (mode === 0 && age < 0.4 && q === 0) {
          const ea = age / 0.4;
          if (this.supportsFilter) ctx.filter = 'none';
          ctx.globalAlpha = (1 - ea) * 0.55 * alpha;
          const es = 1 + easeOutCubic(ea) * 0.35;
          ctx.scale(es, es);
          ctx.lineWidth = Math.max(1, w.size * 0.018);
          ctx.strokeStyle = w.key ? this.accent : '#ffffff';
          ctx.strokeText(w.text, 0, w.size * 0.36);
        }
        ctx.restore();
        drew = true;
      }
      ctx.restore();
    }
    if (!drew) drew = this._drawGapDots(t, f, W / 2, H / 2, H * 0.012);
    return drew;
  }

  _drawGapDots(t, f, x, y, r) {
    const idx = this._activeIndex(t);
    const next = this.lines[idx + 1];
    const prevEnd = idx >= 0 ? this.lines[idx].end : 0;
    if (!next) return false;
    const gap = next.t0 - prevEnd;
    if (gap < 4 || t < prevEnd + 0.4 || t > next.t0 - 0.15) return false;
    const ctx = this.ctx;
    const prog = clamp((t - prevEnd) / (next.t0 - prevEnd), 0, 1);
    const fadeIn = clamp((t - prevEnd - 0.4) / 0.5, 0, 1), fadeOut = clamp((next.t0 - 0.15 - t) / 0.35, 0, 1);
    ctx.save();
    for (let i = 0; i < 3; i++) {
      const fill = clamp(prog * 3 - i, 0, 1);
      const breathe = 1 + 0.18 * Math.sin(t * 3.2 - i * 0.6) + (f.beatPulse || 0) * 0.15;
      ctx.globalAlpha = (0.3 + 0.7 * fill) * fadeIn * fadeOut;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(x + (i - 1) * r * 3.2, y, r * breathe, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    return true;
  }

  _drawKaraoke(t, f) {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    const portrait = H > W * 1.1;
    const idx = Math.max(0, this._activeIndex(t));
    const x0 = W * (portrait ? 0.08 : 0.09);
    // vertical positions (cumulative)
    const gap = H * 0.028;
    const ys = [];
    let acc = 0;
    const lo = Math.max(0, idx - 4), hi = Math.min(this.lines.length - 1, idx + 6);
    for (let i = lo; i <= hi; i++) { ys[i] = acc; acc += this._layoutKaraoke(this.lines[i]).height + gap; }
    const target = ys[idx];
    if (this.scroll < 0 || Math.abs(this.scroll - target) > H * 2 || this._lastIdx === undefined || Math.abs(this._lastIdx - idx) > 3) { this.scroll = target; this.scrollV = 0; }
    this._lastIdx = idx;
    // critically damped spring
    const dt = Math.min(0.05, f.dt || 0.016);
    const k = 90, d = 2 * Math.sqrt(k);
    this.scrollV += (k * (target - this.scroll) - d * this.scrollV) * dt;
    this.scroll += this.scrollV * dt;
    const anchor = H * (portrait ? 0.4 : 0.36);
    let drew = false;
    const L0 = this.lines[idx];
    const inGap = t > L0.end + 0.3;
    for (let i = lo; i <= hi; i++) {
      const L = this.lines[i];
      const lay = this._layoutKaraoke(L);
      const y = anchor + ys[i] - this.scroll;
      if (y > H * 1.05 || y + lay.height < -H * 0.05) continue;
      const dist = Math.abs(i - idx) + (i === idx && inGap ? 1 : 0);
      const isActive = i === idx && !inGap && t >= L.t0 - 0.1;
      const blur = isActive ? 0 : Math.min(H * 0.006, H * (0.0018 + 0.0012 * dist));
      const lineAlpha = isActive ? 1 : Math.max(0.06, 0.27 - 0.05 * dist);
      ctx.save();
      if (this.supportsFilter) ctx.filter = blur > 0.4 ? `blur(${blur.toFixed(1)}px)` : 'none';
      const sc = isActive ? 1 : 0.965;
      ctx.translate(x0, y);
      ctx.scale(sc, sc);
      ctx.font = lay.font;
      ctx.textAlign = 'left';
      lay.rows.forEach((row, ri) => {
        let x = 0;
        const by = ri * lay.lh + lay.size;
        for (const w of row.words) {
          if (isActive) {
            const p = clamp((t - w.t0) / Math.max(0.05, w.t1 - w.t0), 0, 1);
            const lift = w.held ? Math.sin(p * Math.PI) * lay.size * 0.06 : 0;
            ctx.globalAlpha = 1;
            if (p <= 0) ctx.fillStyle = 'rgba(255,255,255,0.38)';
            else if (p >= 1) ctx.fillStyle = '#ffffff';
            else {
              const g = ctx.createLinearGradient(x, 0, x + w.w, 0);
              const edge = 0.12;
              g.addColorStop(0, '#ffffff');
              g.addColorStop(clamp(p - edge * 0.5, 0, 1), '#ffffff');
              g.addColorStop(clamp(p + edge * 0.5, 0, 1), 'rgba(255,255,255,0.38)');
              g.addColorStop(1, 'rgba(255,255,255,0.38)');
              ctx.fillStyle = g;
            }
            if (w.held && p > 0 && p < 1) {
              ctx.save();
              ctx.shadowColor = this.accent;
              ctx.shadowBlur = lay.size * 0.5 * Math.sin(p * Math.PI);
              ctx.fillText(w.text, x, by - lift);
              ctx.restore();
            } else ctx.fillText(w.text, x, by - lift);
          } else {
            ctx.globalAlpha = lineAlpha;
            ctx.fillStyle = '#ffffff';
            ctx.fillText(w.text, x, by);
          }
          x += w.w + lay.space;
        }
      });
      ctx.restore();
      drew = true;
      if (i === idx && inGap) this._drawGapDots(t, f, x0 + lay.size * 0.5, y - gap - lay.size * 0.2, lay.size * 0.14);
    }
    return drew;
  }

  _drawMinimal(t) {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    const idx = this._activeIndex(t);
    let drew = false;
    for (const i of [idx - 1, idx]) {
      if (i < 0) continue;
      const L = this.lines[i];
      const a = clamp((t - L.t0 + 0.1) / 0.3, 0, 1) * (1 - clamp((t - L.end) / 0.35, 0, 1));
      if (a <= 0.003) continue;
      const size = H * 0.042 * this.size;
      const F = this.font === 'serif' ? LYRIC_FONTS.serif : { family: 'Geist', weight: 500, style: 'normal' };
      const font = this._font(F === LYRIC_FONTS.serif ? size * 1.25 : size, F);
      const words = this._visualWords(L, false);
      const { rows, space } = this._wrap(words, W * 0.8, font);
      ctx.save();
      ctx.font = font;
      ctx.textAlign = 'left';
      const lh = size * 1.3;
      let y = H * 0.86 - (rows.length - 1) * lh;
      for (const row of rows) {
        let x = W / 2 - row.width / 2;
        for (const w of row.words) {
          const sung = t >= w.t0 - 0.02;
          const p = clamp((t - w.t0) / 0.22, 0, 1);
          ctx.globalAlpha = a * (sung ? 0.4 + 0.6 * p : 0.28);
          ctx.fillStyle = '#ffffff';
          ctx.fillText(w.text, x, y - (sung ? (1 - easeOutCubic(p)) * size * 0.12 : 0));
          x += w.w + space;
        }
        y += lh;
      }
      ctx.restore();
      drew = true;
    }
    return drew;
  }
}
