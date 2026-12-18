// LRCLIB client (free, open synced-lyrics database). Simple GETs only (no custom headers) so the
// browser never needs a CORS preflight.

const API = 'https://lrclib.net/api';

export const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\(.*?\)|\[.*?\]/g, '').replace(/feat\.?.*$|ft\.?.*$/, '').replace(/[^a-z0-9]+/g, ' ').trim();

export function similarity(a, b) {
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return 0.85;
  const A = new Set(a.split(' ')), B = new Set(b.split(' '));
  let inter = 0; for (const w of A) if (B.has(w)) inter++;
  return inter / Math.max(A.size, B.size);
}

async function getJSON(url, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; throw e; }
  return r.json();
}

export async function searchLyrics({ q, title, artist }, signal) {
  const p = new URLSearchParams();
  if (q) p.set('q', q);
  if (title) p.set('track_name', title);
  if (artist) p.set('artist_name', artist);
  const res = await getJSON(`${API}/search?${p}`, signal);
  return Array.isArray(res) ? res : [];
}

export function rankResults(results, { title, artist, duration }) {
  return results
    .map((r) => {
      let s = similarity(r.trackName, title) * 2 + similarity(r.artistName, artist) * 1.4;
      if (duration && r.duration) s -= Math.min(2, Math.abs(r.duration - duration) / 6);
      if (r.syncedLyrics) s += 1.2;
      if (r.instrumental) s -= 0.5;
      return { r, s };
    })
    .sort((a, b) => b.s - a.s)
    .map((x) => x.r);
}

// Best-effort automatic lookup. Resolves to an LRCLIB record (with syncedLyrics) or null.
export async function findLyrics({ title, artist, album, duration }, signal) {
  if (!title) return null;
  if (artist) {
    try {
      const p = new URLSearchParams({ track_name: title, artist_name: artist });
      if (album) p.set('album_name', album);
      if (duration) p.set('duration', String(Math.round(duration)));
      const rec = await getJSON(`${API}/get?${p}`, signal);
      if (rec && rec.syncedLyrics) return rec;
    } catch (e) { if (e.name === 'AbortError') throw e; }
  }
  const tries = [];
  if (artist) tries.push({ title, artist });
  tries.push({ q: `${artist} ${title}`.trim() });
  for (const t of tries) {
    try {
      const res = rankResults(await searchLyrics(t, signal), { title, artist, duration });
      const best = res.find((r) => r.syncedLyrics && (!duration || !r.duration || Math.abs(r.duration - duration) < 8));
      if (best) return best;
    } catch (e) { if (e.name === 'AbortError') throw e; }
  }
  return null;
}
