// Word-level timing for line-synced lyrics: estimate each word's span from syllable counts and a
// natural singing rate, then snap word starts to detected vocal onsets from the song map.

function syllables(word) {
  const w = word.toLowerCase().replace(/[^a-zà-ÿ']/g, '');
  if (!w) return 1;
  if (w.length <= 3) return 1;
  const groups = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '').match(/[aeiouyà-ÿ]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

function nearest(arr, t) {
  let lo = 0, hi = arr.length - 1;
  if (hi < 0) return null;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < t) lo = m + 1; else hi = m; }
  const a = arr[lo], b = lo > 0 ? arr[lo - 1] : Infinity;
  return Math.abs(a - t) < Math.abs(b - t) ? a : b;
}

export function prepareLines(lines, analysis) {
  const vocal = analysis && analysis.events ? analysis.events.vocal : null;
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    const next = lines[i + 1];
    const lineDur = Math.max(0.3, (next ? next.t0 : L.t1) - L.t0);
    if (!L.words || !L.words.length) {
      const parts = L.text.split(/\s+/).filter(Boolean);
      const syl = parts.map(syllables);
      const total = syl.reduce((a, b) => a + b, 0);
      const singDur = Math.min(lineDur * 0.9, Math.max(parts.length * 0.2, total / 3.7 + 0.15));
      const weights = syl.map((s) => s + 0.4);
      const wsum = weights.reduce((a, b) => a + b, 0);
      let t = L.t0;
      L.words = parts.map((p, k) => {
        const d = singDur * weights[k] / wsum;
        const w = { text: p, t0: t, t1: t + d, space: k < parts.length - 1, estimated: true };
        t += d;
        return w;
      });
      // snap to vocal onsets (keeps order, min 70 ms per word)
      if (vocal && vocal.length) {
        for (let k = 1; k < L.words.length; k++) {
          const w = L.words[k];
          const n = nearest(vocal, w.t0);
          if (n !== null && Math.abs(n - w.t0) < 0.14 && n > L.words[k - 1].t0 + 0.07 && n < L.t0 + lineDur - 0.05) {
            L.words[k - 1].t1 = n;
            const shift = n - w.t0;
            w.t0 = n;
            w.t1 = Math.max(n + 0.07, w.t1 + shift * 0.5);
          }
        }
        for (let k = 0; k < L.words.length - 1; k++) L.words[k].t1 = Math.min(L.words[k].t1, L.words[k + 1].t0);
      }
    }
    const last = L.words[L.words.length - 1];
    // visual end: hold the line a little after the last word, but not across a long gap
    L.end = Math.min(next ? next.t0 : Infinity, Math.max(last.t1 + 0.9, L.t0 + 1.2), L.t0 + lineDur);
    L.index = i;
    // emphasis: long held words + the longest word of the line
    let longest = null;
    for (const w of L.words) {
      w.held = w.t1 - w.t0 > 0.75;
      const clean = w.text.replace(/[^\p{L}\p{N}]/gu, '');
      if (!longest || clean.length > longest.len) longest = { w, len: clean.length };
    }
    if (longest && longest.len >= 5) longest.w.key = true;
  }
  return lines;
}
