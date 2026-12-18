// Palettes: curated presets, palette-from-album-art (k-means with vibrancy weighting) and
// palette-from-key (Camelot wheel -> hue wheel, so harmonically adjacent songs get adjacent colours).
// Palettes are 5 colours: [background, primary, secondary, accent, highlight].

export const PRESETS = {
  aurora: { name: 'Aurora', colors: ['#04060d', '#2b6cff', '#8a3dff', '#ff3fbf', '#e4f4ff'] },
  vapor: { name: 'Vapor', colors: ['#07030b', '#ff2fa8', '#8f4bff', '#2fd4ff', '#ffe9fb'] },
  ember: { name: 'Ember', colors: ['#080303', '#ff3d17', '#ff8a1f', '#ffc94a', '#fff2dc'] },
  glacier: { name: 'Glacier', colors: ['#020609', '#0b84ff', '#19e6d4', '#8af7ff', '#f2fdff'] },
  toxic: { name: 'Toxic', colors: ['#030702', '#18d65a', '#b6ff1f', '#00e5ff', '#f4ffe9'] },
  noir: { name: 'Noir Gold', colors: ['#060504', '#8a5a1a', '#d49a3a', '#f2cf7a', '#fff8e6'] },
  mono: { name: 'Mono', colors: ['#050506', '#4a505c', '#9aa3b5', '#dfe4ee', '#ffffff'] },
  crimson: { name: 'Crimson', colors: ['#070204', '#ff1744', '#ff4d8d', '#7c4dff', '#ffe6ee'] },
};

const s2l = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const l2s = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}
export function rgbToHex([r, g, b]) {
  const c = (v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}
function rgbToHsv([r, g, b]) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h /= 6; if (h < 0) h += 1;
  }
  return [h, mx ? d / mx : 0, mx];
}
export function hsvToRgb(h, s, v) {
  h = ((h % 1) + 1) % 1;
  const i = Math.floor(h * 6), f = h * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
}

// sRGB 0..1 triplets -> flat linear Float32Array(15) for shaders
export function toLinear(colors) {
  const out = new Float32Array(15);
  colors.forEach((c, i) => { out[i * 3] = s2l(c[0]); out[i * 3 + 1] = s2l(c[1]); out[i * 3 + 2] = s2l(c[2]); });
  return out;
}
export function linearToHex(lin, i) { return rgbToHex([l2s(lin[i * 3]), l2s(lin[i * 3 + 1]), l2s(lin[i * 3 + 2])]); }

export function presetColors(id) { return (PRESETS[id] || PRESETS.aurora).colors.map(hexToRgb); }

export function fromKey(key) {
  if (!key) return presetColors('aurora');
  const n = parseInt(key.camelot, 10) || 8;
  const minor = key.mode === 'minor';
  const h = ((n - 1) / 12 + 0.58) % 1;
  const s = minor ? 0.82 : 0.72;
  return [
    hsvToRgb(h + 0.02, 0.7, 0.05),
    hsvToRgb(h, s, 1.0),
    hsvToRgb(h + (minor ? 0.09 : -0.09), s, 0.95),
    hsvToRgb(h + 0.45, minor ? 0.75 : 0.65, 1.0),
    hsvToRgb(h + 0.05, 0.1, 1.0),
  ];
}

export function fromImage(img) {
  const N = 72;
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(img, 0, 0, N, N);
  const d = x.getImageData(0, 0, N, N).data;
  const px = [];
  for (let i = 0; i < d.length; i += 4) px.push([d[i] / 255, d[i + 1] / 255, d[i + 2] / 255]);
  // k-means
  const K = 8;
  let cent = [];
  for (let k = 0; k < K; k++) cent.push(px[Math.floor((k + 0.5) / K * px.length)].slice());
  const assign = new Int32Array(px.length);
  for (let it = 0; it < 10; it++) {
    const sum = Array.from({ length: K }, () => [0, 0, 0, 0]);
    for (let i = 0; i < px.length; i++) {
      let best = 0, bd = 1e9;
      for (let k = 0; k < K; k++) {
        const dr = px[i][0] - cent[k][0], dg = px[i][1] - cent[k][1], db = px[i][2] - cent[k][2];
        const dd = dr * dr + dg * dg + db * db;
        if (dd < bd) { bd = dd; best = k; }
      }
      assign[i] = best;
      const s = sum[best]; s[0] += px[i][0]; s[1] += px[i][1]; s[2] += px[i][2]; s[3]++;
    }
    cent = sum.map((s, k) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : cent[k]));
    cent.forEach((c2, k) => { c2.n = sum[k][3]; });
  }
  const clusters = cent.map((c2) => ({ rgb: c2, n: c2.n || 0, hsv: rgbToHsv(c2) })).filter((c2) => c2.n > 0);
  // vibrancy-weighted ranking
  clusters.forEach((c2) => { c2.score = Math.pow(c2.hsv[1], 1.2) * Math.pow(c2.hsv[2], 0.8) * Math.sqrt(c2.n); });
  const vivid = clusters.filter((c2) => c2.hsv[1] > 0.22 && c2.hsv[2] > 0.25).sort((a, b) => b.score - a.score);
  if (!vivid.length) {
    // black-and-white or near-grey cover: stay monochrome, keeping only a hint of its tint
    const dom = clusters.slice().sort((a, b) => b.n - a.n)[0].hsv;
    const h = dom[0], sat = Math.min(0.22, dom[1]);
    return [hsvToRgb(h, sat, 0.04), hsvToRgb(h, sat * 0.9, 0.6), hsvToRgb(h, sat * 0.7, 0.82), hsvToRgb(h, sat * 0.5, 1), hsvToRgb(h, 0.04, 1)];
  }
  const picks = [];
  for (const c2 of vivid) {
    if (picks.every((p) => Math.min(Math.abs(p.hsv[0] - c2.hsv[0]), 1 - Math.abs(p.hsv[0] - c2.hsv[0])) > 0.06)) picks.push(c2);
    if (picks.length === 3) break;
  }
  // too monochrome? synthesise harmonious companions from the dominant hue
  const base = picks[0] ? picks[0].hsv : rgbToHsv(clusters.sort((a, b) => b.n - a.n)[0].rgb);
  while (picks.length < 3) {
    const off = picks.length === 1 ? 0.08 : -0.12;
    picks.push({ hsv: [base[0] + off, Math.max(0.55, base[1]), 1] });
  }
  const vivify = (hsv) => hsvToRgb(hsv[0], Math.min(1, Math.max(0.6, hsv[1] * 1.15)), Math.max(0.85, hsv[2]));
  const dark = clusters.slice().sort((a, b) => a.hsv[2] - b.hsv[2])[0];
  const bg = hsvToRgb(dark.hsv[0], Math.min(0.6, dark.hsv[1]), 0.045);
  const light = clusters.slice().sort((a, b) => b.hsv[2] - a.hsv[2])[0];
  const hl = hsvToRgb(light.hsv[0], Math.min(0.15, light.hsv[1] * 0.5), 1);
  return [bg, vivify(picks[0].hsv), vivify(picks[1].hsv), vivify(picks[2].hsv), hl];
}

export class PaletteState {
  constructor() {
    this.current = toLinear(presetColors('aurora'));
    this.target = this.current.slice();
  }
  set(colors, instant = false) {
    this.target = toLinear(colors);
    if (instant) this.current.set(this.target);
  }
  update(dt) {
    const k = 1 - Math.exp(-dt * 1.8);
    for (let i = 0; i < 15; i++) this.current[i] += (this.target[i] - this.current[i]) * k;
  }
  cssAccent() { return linearToHex(this.current, 3); }
  cssPrimary() { return linearToHex(this.current, 1); }
  cssColors() { return [0, 1, 2, 3, 4].map((i) => linearToHex(this.current, i)); }
}
