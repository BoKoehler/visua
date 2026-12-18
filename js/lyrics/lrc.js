// LRC parser with Enhanced-LRC word / syllable timing (<mm:ss.xx>) and multi-timestamp lines.
// Output: [{ t0, t1, text, words: [{ text, t0, t1, space }] , timed: bool }]

const TIME = /(\d+):(\d+(?:[.:]\d+)?)/;
const toSec = (m, s) => +m * 60 + parseFloat(String(s).replace(':', '.'));

function parseWords(rest, lineT) {
  // Split on <mm:ss.xx> tags; tokens alternate text / time.
  const re = /<(\d+):(\d+(?:[.:]\d+)?)>/g;
  const tags = [];
  let m;
  while ((m = re.exec(rest))) tags.push({ t: toSec(m[1], m[2]), at: m.index, end: re.lastIndex });
  if (!tags.length) return { text: rest.trim(), words: null };
  const words = [];
  // text before the first tag belongs to the line timestamp
  const lead = rest.slice(0, tags[0].at);
  const segs = [];
  if (lead.trim()) segs.push({ text: lead, t: lineT });
  for (let i = 0; i < tags.length; i++) {
    const txt = rest.slice(tags[i].end, i + 1 < tags.length ? tags[i + 1].at : rest.length);
    segs.push({ text: txt, t: tags[i].t });
  }
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const next = segs[i + 1];
    const raw = s.text;
    if (!raw.trim()) continue;
    // a segment may contain several words; split them, sharing the segment's time span evenly
    const parts = raw.trim().split(/\s+/);
    const t0 = s.t, t1 = next ? next.t : s.t + 0.6;
    parts.forEach((p, k) => {
      words.push({
        text: p,
        t0: t0 + (t1 - t0) * (k / parts.length),
        t1: t0 + (t1 - t0) * ((k + 1) / parts.length),
        space: k < parts.length - 1 || /\s$/.test(raw),
      });
    });
  }
  if (words.length) words[words.length - 1].space = false;
  const text = words.map((w) => w.text + (w.space ? ' ' : '')).join('').trim();
  return { text, words };
}

export function parseLRC(src) {
  const meta = {};
  let offset = 0;
  const entries = [];
  for (const raw of String(src).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const mm = /^\[([a-z]+):(.*)\]$/i.exec(line);
    if (mm && !TIME.test(mm[1] + ':' + mm[2].slice(0, 2)) && isNaN(+mm[1])) {
      const k = mm[1].toLowerCase();
      if (k === 'offset') offset = (parseInt(mm[2], 10) || 0) / 1000;
      else meta[k] = mm[2].trim();
      continue;
    }
    const tagRe = /\[(\d+):(\d+(?:[.:]\d+)?)\]/y;
    const times = [];
    let pos = 0, m;
    tagRe.lastIndex = 0;
    while ((m = tagRe.exec(line))) { times.push(toSec(m[1], m[2])); pos = tagRe.lastIndex; }
    if (!times.length) continue;
    let rest = line.slice(pos).replace(/^\s*(v\d+|[MFD]):\s*/i, ''); // voice markers
    for (let i = 0; i < times.length; i++) {
      const { text, words } = parseWords(rest, times[i]);
      let w = words;
      if (w && i > 0) { const d = times[i] - times[0]; w = w.map((x) => ({ ...x, t0: x.t0 + d, t1: x.t1 + d })); }
      entries.push({ t0: times[i], text, words: w });
    }
  }
  // LRC offset: positive = lyrics shown earlier
  entries.forEach((e) => {
    e.t0 -= offset;
    if (e.words) e.words.forEach((w) => { w.t0 -= offset; w.t1 -= offset; });
  });
  entries.sort((a, b) => a.t0 - b.t0);
  const lines = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const next = entries[i + 1];
    const clean = e.text.replace(/^[♪♫\s]+|[♪♫\s]+$/g, '');
    if (!clean) continue; // gap marker: just ends the previous line
    const t1 = next ? next.t0 : e.t0 + 6;
    lines.push({ t0: e.t0, t1, text: e.text, words: e.words, timed: !!e.words });
  }
  return { meta, lines };
}

export function linesToLRC(lines) {
  const f = (t) => {
    const m = Math.floor(t / 60), s = t - m * 60;
    return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
  };
  return lines.map((l) => `[${f(l.t0)}]${l.text}`).join('\n');
}
