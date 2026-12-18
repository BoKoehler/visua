// Cover-art lookup for tracks that carry no embedded picture (or for live capture once the song is
// known). iTunes Search first: large, clean covers for most commercial music. MusicBrainz + the
// Cover Art Archive as a fallback for everything else. Covers are loaded with CORS so they can feed
// the palette extractor and the GPU; a cover that cannot be loaded that way is skipped.

import { similarity } from '../lyrics/provider.js';

const TIMEOUT = 9000;

function withTimeout(signal, ms) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  if (signal) {
    if (signal.aborted) ac.abort();
    else signal.addEventListener('abort', () => ac.abort(), { once: true });
  }
  return { signal: ac.signal, done: () => clearTimeout(t) };
}

async function getJSON(url, signal) {
  const w = withTimeout(signal, TIMEOUT);
  try {
    const r = await fetch(url, { signal: w.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { w.done(); }
}

// JSONP fallback for APIs that answer scripts but not cross-origin fetches.
let jsonpSeq = 0;
function jsonp(url, signal) {
  return new Promise((resolve, reject) => {
    const cb = `__visuaCb${Date.now().toString(36)}${jsonpSeq++}`;
    const s = document.createElement('script');
    let timer = 0;
    const cleanup = () => { clearTimeout(timer); delete window[cb]; s.remove(); };
    window[cb] = (d) => { cleanup(); resolve(d); };
    s.onerror = () => { cleanup(); reject(new Error('JSONP failed')); };
    timer = setTimeout(() => { cleanup(); reject(new Error('timeout')); }, TIMEOUT);
    if (signal) signal.addEventListener('abort', () => { cleanup(); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
    s.src = `${url}${url.includes('?') ? '&' : '?'}callback=${cb}`;
    document.head.appendChild(s);
  });
}

async function getJSONAnyway(url, signal) {
  try { return await getJSON(url, signal); } catch (e) {
    if (e.name === 'AbortError' && signal && signal.aborted) throw e;
    return jsonp(url, signal);
  }
}

export function loadImage(url, signal) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    const timer = setTimeout(() => { img.src = ''; reject(new Error('timeout')); }, TIMEOUT);
    img.onload = () => { clearTimeout(timer); resolve(img); };
    img.onerror = () => { clearTimeout(timer); reject(new Error('image failed')); };
    if (signal) signal.addEventListener('abort', () => { clearTimeout(timer); img.src = ''; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
    img.src = url;
  });
}

function score(cand, { title, artist, album, duration }) {
  const st = similarity(cand.title, title);
  const sa = artist ? similarity(cand.artist, artist) : 0.5;
  let s = st * 2 + sa * 1.5;
  if (album && cand.album) s += similarity(cand.album, album) * 0.8;
  if (duration && cand.duration) s -= Math.min(1.2, Math.abs(cand.duration - duration) / 12);
  // compilations and karaoke/tribute versions rarely carry the right cover
  if (/karaoke|tribute|made famous|in the style of|cover version/i.test(`${cand.album} ${cand.artist}`)) s -= 1.5;
  // with no artist to go on, only a duration match can tell same-named songs apart
  const durOk = duration && cand.duration && Math.abs(cand.duration - duration) < 3;
  // a remix / live / sped-up release usually has its own cover: only use one when nothing else fits
  const alt = ALT.test(`${cand.title} ${cand.album}`) && !ALT.test(`${title} ${album || ''}`);
  if (alt) s -= 1.2;
  return { s, alt, ok: st >= 0.85 && (artist ? sa >= 0.5 : !!durOk) };
}

const ALT = /\b(remix|rmx|live|acoustic|instrumental|sped ?up|slowed|reverb|nightcore|8d|karaoke|cover|version|edit|demo|mix)\b/i;

async function fromITunes(q, signal) {
  const term = `${q.artist || ''} ${q.title}`.trim();
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=20`;
  const data = await getJSONAnyway(url, signal);
  const ranked = (data.results || [])
    .filter((r) => r.artworkUrl100)
    .map((r) => {
      const cand = { title: r.trackName, artist: r.artistName, album: r.collectionName, duration: r.trackTimeMillis ? r.trackTimeMillis / 1000 : 0 };
      return { r, ...score(cand, q) };
    })
    .filter((x) => x.ok)
    .sort((a, b) => b.s - a.s);
  return ranked.slice(0, 3).map(({ r, alt }) => ({
    url: r.artworkUrl100.replace(/\/\d+x\d+(bb)?\.(jpg|png|webp)$/i, '/1000x1000bb.jpg'),
    album: r.collectionName, artist: r.artistName, title: r.trackName, source: 'iTunes', alt,
  }));
}

async function fromMusicBrainz(q, signal) {
  const esc = (s) => s.replace(/(["\\])/g, '\\$1');
  let query = `recording:"${esc(q.title)}"`;
  if (q.artist) query += ` AND artist:"${esc(q.artist)}"`;
  const data = await getJSON(`https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(query)}&fmt=json&limit=10`, signal);
  const out = [];
  for (const rec of data.recordings || []) {
    const cand = { title: rec.title, artist: (rec['artist-credit'] || []).map((a) => a.name).join(' '), album: '', duration: rec.length ? rec.length / 1000 : 0 };
    const sc = score(cand, q);
    if (!sc.ok || sc.alt) continue;
    const releases = (rec.releases || []).slice().sort((a, b) => {
      const w = (r) => (r.status === 'Official' ? 0 : 2) + (/album|single|ep/i.test(r['release-group']?.['primary-type'] || '') ? 0 : 1) + (r['release-group']?.['secondary-types']?.length ? 1 : 0);
      return w(a) - w(b);
    });
    for (const rel of releases) {
      const rg = rel['release-group'] && rel['release-group'].id;
      if (rg && !out.some((o) => o.rg === rg)) out.push({ rg, url: `https://coverartarchive.org/release-group/${rg}/front-500`, album: rel.title, artist: cand.artist, title: rec.title, source: 'Cover Art Archive' });
      if (out.length >= 3) return out;
    }
  }
  return out;
}

// Resolves { img, url, source, album } or null. Never throws except on abort.
export async function findArtwork({ title, artist, album, duration }, signal) {
  if (!title || title === 'Untitled') return null;
  const q = { title, artist, album, duration };
  const tryLoad = async (cands) => {
    for (const c of cands) {
      try {
        const img = await loadImage(c.url, signal);
        if (img.naturalWidth >= 64) return { img, ...c };
      } catch (e) { if (signal && signal.aborted) throw e; }
    }
    return null;
  };
  // the original release's cover from either source beats an alternate version's cover
  let later = [];
  for (const provider of [fromITunes, fromMusicBrainz]) {
    let cands = [];
    try { cands = await provider(q, signal); } catch (e) { if (signal && signal.aborted) throw e; continue; }
    later = later.concat(cands.filter((c) => c.alt));
    const hit = await tryLoad(cands.filter((c) => !c.alt));
    if (hit) return hit;
  }
  return tryLoad(later);
}
