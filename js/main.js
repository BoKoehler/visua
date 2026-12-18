// VISUA — app glue. Audio engine -> analysis (live + offline song map) -> conductor -> director ->
// renderer + lyric layer, plus the interface, lyrics lookup and video export.

import { AudioEngine } from './audio/engine.js';
import { Analyzer } from './audio/analyzer.js';
import { Conductor } from './audio/conductor.js';
import { analyzeBuffer, cancelAnalyses } from './audio/analysis.js';
import { DEMO_META, demoLRC, renderDemo } from './audio/demo.js';
import { Renderer, SCENES } from './gfx/renderer.js';
import { Director } from './gfx/director.js';
import { PaletteState, PRESETS, presetColors, fromKey, fromImage } from './gfx/palette.js';
import { LyricRenderer, LYRIC_FONTS } from './lyrics/render.js';
import { parseLRC } from './lyrics/lrc.js';
import { prepareLines } from './lyrics/timing.js';
import { readTags } from './lyrics/tags.js';
import { findLyrics, searchLyrics, rankResults, norm } from './lyrics/provider.js';
import { findArtwork } from './meta/artwork.js';
import { Timeline, fmtTime } from './ui/timeline.js';
import { Hud } from './ui/hud.js';
import { $, seg, range, toggle, toast, loadSettings, saveSettings, fillRange } from './ui/controls.js';
import { Recorder, ASPECTS, saveFile, canSave, recordingSupported } from './recorder.js';

const body = document.body;
const coarse = matchMedia('(pointer: coarse)').matches;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const DEFAULTS = {
  quality: coarse ? 'low' : 'medium', maxRes: coarse ? '720' : '1080',
  fx: 1, bloom: 1, chroma: 1, grain: 1, flashes: 1,
  trails: true, glitch: true, reduceFlash: reducedMotion, letterbox: false,
  autoRes: true, renderScale: 1, locked: false,
  auto: true, cuts: true, palette: 'auto',
  lyricStyle: 'edit', lyricFont: 'anton', lyricSize: 1,
  sens: 1, av: 0, aspect: '16:9', volume: 0.9, muted: false, online: true,
};
const settings = loadSettings(DEFAULTS);
settings.locked = false;
const persist = () => saveSettings(settings, ['locked']);

// ---------------------------------------------------------------- core
const canvas = $('gl');
const engine = new AudioEngine();
const analyzer = new Analyzer(engine);
const conductor = new Conductor(engine, analyzer);
const palette = new PaletteState();
const lyricR = new LyricRenderer();
let renderer, director;
try {
  renderer = new Renderer(canvas, palette, settings);
  director = new Director(renderer);
} catch (e) {
  console.error(e);
  $('dropzone').innerHTML = `<div class="drop-title">WebGL2 unavailable</div><div class="drop-sub">${e.message} Try a current Chrome, Edge, Firefox or Safari with hardware acceleration enabled.</div>`;
  throw e;
}
director.auto = settings.auto;
director.cameraCuts = settings.cuts;
conductor.sensitivity = settings.sens;
engine.userOffset = settings.av;
engine.volume = settings.muted ? 0 : settings.volume;
body.classList.toggle('muted', settings.muted);
lyricR.setStyle(settings.lyricStyle === 'off' ? 'edit' : settings.lyricStyle);
lyricR.enabled = settings.lyricStyle !== 'off';
lyricR.setFont(settings.lyricFont);
lyricR.setSize(settings.lyricSize);

const recorder = new Recorder(canvas, () => (engine.recordDest ? engine.recordDest.stream : null));
const hud = new Hud();
const timeline = new Timeline($('timeline'), $('tlCanvas'), $('tlHover'), {
  onSeek: (t) => { engine.seek(t); conductor.resync(engine.heardTime); },
});

const state = {
  token: 0, track: null, analysis: null, art: null, artURL: null,
  recording: false, exportWhole: false,
};
const lyr = { raw: null, source: '', offset: 0, abort: null, liveT0: null };

// Fonts for the lyric layer must be loaded before Canvas2D can use them.
Promise.all(Object.values(LYRIC_FONTS).map((F) => document.fonts.load(`${F.style} ${F.weight} 64px "${F.family}"`).catch(() => null)))
  .then(() => lyricR.invalidate());
document.fonts.ready.then(() => lyricR.invalidate());

// ---------------------------------------------------------------- sizing
const RES_CAP = { 720: 1280 * 720, 1080: 1920 * 1080, 1440: 2560 * 1440, native: Infinity };
function resize() {
  let w, h;
  const A = ASPECTS[settings.aspect];
  if (state.recording && A && A.w) {
    w = A.w; h = A.h;
    const s = Math.min(innerWidth / w, innerHeight / h);
    canvas.style.width = `${Math.floor(w * s)}px`;
    canvas.style.height = `${Math.floor(h * s)}px`;
  } else {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    w = innerWidth * dpr; h = innerHeight * dpr;
    const cap = state.recording ? 1920 * 1080 : RES_CAP[settings.maxRes] || RES_CAP[1080];
    if (w * h > cap) { const s = Math.sqrt(cap / (w * h)); w *= s; h *= s; }
    w = Math.round(w / 2) * 2; h = Math.round(h / 2) * 2;
    canvas.style.width = '100%'; canvas.style.height = '100%';
  }
  renderer.resize(w, h);
  lyricR.resize(w, h);
}
addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- palette
function autoPalette() {
  if (settings.palette !== 'auto') { palette.set(presetColors(settings.palette)); return; }
  if (state.art) {
    try { palette.set(fromImage(state.art)); return; } catch (e) { /* tainted or odd image */ }
  }
  if (state.analysis && state.analysis.key) palette.set(fromKey(state.analysis.key));
  else palette.set(presetColors('aurora'));
}
autoPalette();
palette.current.set(palette.target);

let cssKey = '';
function syncColors() {
  const c = palette.cssColors();
  const key = c.join();
  if (key === cssKey) return;
  cssKey = key;
  const root = document.documentElement.style;
  root.setProperty('--primary', c[1]);
  root.setProperty('--accent', c[2]);
  root.setProperty('--accent2', c[3]);
  lyricR.setColors(c[3], c[2]);
  hud.setColors(c[1], c[3]);
  timeline.setColors(c);
}

// ---------------------------------------------------------------- lyrics
function cloneLines(lines) {
  return lines.map((L) => ({ ...L, words: L.words ? L.words.map((w) => ({ ...w })) : null }));
}
function syltToLines(items) {
  const hasBreaks = items.some((it) => /^\s*[\r\n]|[\r\n]\s*$/.test(it.text));
  const lines = [];
  if (!hasBreaks) {
    for (const it of items) if (it.text.trim()) lines.push({ t0: it.t, t1: it.t + 4, text: it.text.trim(), words: null, timed: false });
  } else {
    let cur = null;
    for (const it of items) {
      if (!cur || /^\s*[\r\n]/.test(it.text)) { cur = { t0: it.t, words: [] }; lines.push(cur); }
      const txt = it.text.replace(/[\r\n]/g, '');
      if (txt.trim()) cur.words.push({ text: txt.trim(), t0: it.t, t1: it.t + 0.4, space: /\s$/.test(txt) || /^\s/.test(txt) });
    }
    lines.forEach((L) => { L.text = L.words.map((w) => w.text).join(' '); L.timed = !!L.words.length; if (!L.words.length) L.words = null; });
  }
  for (let i = 0; i < lines.length; i++) lines[i].t1 = lines[i + 1] ? lines[i + 1].t0 : lines[i].t0 + 5;
  return lines.filter((L) => L.text);
}

function setLyricStatus(text, cls = '') {
  const el = $('lyrStatus');
  el.textContent = text;
  el.className = 'lyr-status' + (cls ? ' ' + cls : '');
}

function applyLyrics(rawLines, source) {
  const timed = rawLines.filter((L) => isFinite(L.t0) && L.text && L.text.trim());
  if (!timed.length) return false;
  lyr.raw = timed; lyr.source = source;
  rebuildLyrics();
  setLyricStatus(`${timed.length} synced lines · ${source}`, 'ok');
  return true;
}
function rebuildLyrics() {
  if (!lyr.raw) { lyricR.setLines([]); timeline.setLyrics(null); return; }
  const lines = prepareLines(cloneLines(lyr.raw), state.analysis);
  lyricR.setLines(lines);
  timeline.setLyrics(lines);
}
function clearLyrics() {
  if (lyr.abort) lyr.abort.abort();
  lyr.raw = null; lyr.source = '';
  rebuildLyrics();
  setLyricStatus('No lyrics loaded');
}

async function resolveLyrics(tags, lrcText, duration, token) {
  if (lrcText) {
    const p = parseLRC(lrcText);
    if (applyLyrics(p.lines, 'bundled')) return;
  }
  if (tags.synced && tags.synced.length) {
    if (applyLyrics(syltToLines(tags.synced), 'embedded tags')) return;
  }
  if (tags.lyrics && /\[\d+:\d+/.test(tags.lyrics)) {
    if (applyLyrics(parseLRC(tags.lyrics).lines, 'embedded tags')) return;
  }
  if (!tags.title || tags.title === 'Untitled') { setLyricStatus('No lyrics — search by title in this panel'); return; }
  if (!settings.online) { setLyricStatus('Online lookups are off — load an .lrc or turn them on below'); return; }
  setLyricStatus(`Looking up “${tags.title}” on LRCLIB…`, 'busy');
  if (lyr.abort) lyr.abort.abort();
  const ac = new AbortController();
  lyr.abort = ac;
  try {
    const rec = await findLyrics({ title: tags.title, artist: tags.artist, album: tags.album, duration }, ac.signal);
    if (token !== state.token) return;
    if (rec && rec.syncedLyrics && applyLyrics(parseLRC(rec.syncedLyrics).lines, 'LRCLIB')) {
      toast(`Synced lyrics found · ${rec.trackName || tags.title}`);
      // a file without tags only had its filename to go on: adopt LRCLIB's cleaner metadata
      if (!tags.fromTags && rec.trackName) {
        setTrackMeta(rec.trackName, rec.artistName);
        Object.assign(state.track, { title: rec.trackName, artist: rec.artistName, album: rec.albumName });
        lyricR.setTitleCard({ title: rec.trackName, artist: rec.artistName, t0: 0.15 });
        if (!state.art) lookupArt({ title: rec.trackName, artist: rec.artistName, album: rec.albumName, duration }, token);
      }
    } else {
      setLyricStatus(rec && rec.instrumental ? 'Marked instrumental on LRCLIB' : 'No synced lyrics found — try a manual search');
    }
  } catch (e) {
    if (e.name === 'AbortError' || token !== state.token) return;
    setLyricStatus('Could not reach LRCLIB — load an .lrc file instead');
  }
}

async function manualSearch() {
  const title = $('qTitle').value.trim(), artist = $('qArtist').value.trim();
  if (!title && !artist) return;
  const box = $('results');
  box.innerHTML = '<span class="muted">Searching…</span>';
  try {
    const res = rankResults(await searchLyrics(artist ? { title, artist } : { q: title }), { title, artist, duration: engine.duration });
    box.innerHTML = '';
    if (!res.length) { box.innerHTML = '<span class="muted">Nothing found.</span>'; return; }
    for (const r of res.slice(0, 12)) {
      const b = document.createElement('button');
      b.className = 'result';
      const kind = r.syncedLyrics ? 'SYNCED' : r.instrumental ? 'INSTR.' : 'PLAIN';
      b.innerHTML = `<div><b></b><small></small></div><span class="badge ${r.syncedLyrics ? 'synced' : ''}">${kind}</span>`;
      b.querySelector('b').textContent = r.trackName;
      b.querySelector('small').textContent = `${r.artistName}${r.albumName ? ' · ' + r.albumName : ''}${r.duration ? ' · ' + fmtTime(r.duration) : ''}`;
      b.disabled = !r.syncedLyrics;
      b.style.opacity = r.syncedLyrics ? 1 : 0.45;
      b.addEventListener('click', () => {
        if (!applyLyrics(parseLRC(r.syncedLyrics).lines, 'LRCLIB')) return;
        toast(`Lyrics loaded · ${r.trackName}`);
        // live input and untagged files only had a guess for a name: take the one the user picked
        if (engine.mode === 'live' || (state.track && !state.track.fromTags)) {
          setTrackMeta(r.trackName, r.artistName);
          if (state.track) Object.assign(state.track, { title: r.trackName, artist: r.artistName, album: r.albumName });
        }
        if (!state.art) lookupArt({ title: r.trackName, artist: r.artistName, album: r.albumName, duration: r.duration }, state.token);
      });
      box.appendChild(b);
    }
  } catch (e) {
    box.innerHTML = '<span class="muted">Could not reach LRCLIB.</span>';
  }
}

function lyricTime() {
  if (engine.mode === 'file') return engine.heardTime + lyr.offset;
  if (engine.mode === 'live' && lyr.liveT0 !== null && engine.ctx) return engine.ctx.currentTime - lyr.liveT0 + lyr.offset;
  return -100;
}

// ---------------------------------------------------------------- loading
function showProgress(stage, p) {
  $('progress').hidden = false;
  $('pStage').textContent = stage;
  $('pPct').textContent = `${Math.round(p * 100)}%`;
  $('pBar').style.width = `${(p * 100).toFixed(1)}%`;
}
function hideProgress() { $('progress').hidden = true; }

function enterPlayer(live = false) {
  body.classList.remove('landing');
  body.classList.toggle('live', live);
  $('dock').hidden = false;
  $('track').hidden = false;
  $('telemetry').hidden = false;
  $('livePill').hidden = !live;
  $('liveSyncField').hidden = !live;
  poke();
}
function exitToLanding() {
  body.classList.add('landing');
  body.classList.remove('live', 'playing');
  $('dock').hidden = true; $('track').hidden = true; $('telemetry').hidden = true;
  closeDrawer();
}

function setTrackMeta(title, artist) {
  $('title').textContent = title || 'Untitled';
  $('artist').textContent = artist || '';
  document.title = `${title || 'Untitled'}${artist ? ' — ' + artist : ''} · VISUA`;
  $('qTitle').value = title && title !== 'Untitled' ? title : '';
  $('qArtist').value = artist || '';
}

function setArtImage(img, src) {
  state.art = img;
  const el = $('art');
  el.crossOrigin = 'anonymous'; // same request mode as the lookup, so the cover is fetched once
  el.src = src;
  renderer.setArt(img);
  autoPalette();
}

async function lookupArt(q, token) {
  if (!settings.online || !q.title) return;
  // the filename guess and LRCLIB's answer are often the same song: never look it up twice
  const key = `${token}|${norm(q.title)}|${norm(q.artist)}`;
  if (state.artKey === key) return;
  if (state.artAbort) state.artAbort.abort();
  const ac = new AbortController();
  state.artAbort = ac; state.artKey = key;
  try {
    const found = await findArtwork(q, ac.signal);
    if (!found || token !== state.token || state.art) return;
    setArtImage(found.img, found.url);
    toast(`Cover art matched · ${found.album || found.title} (${found.source})`);
  } catch (e) {
    // aborted or offline: keep the key palette (and allow a retry of the same query later)
    if (state.artKey === key && state.artAbort === ac) state.artKey = null;
  } finally {
    if (state.artAbort === ac) state.artAbort = null;
  }
}

async function setArtFromBlob(blob) {
  if (state.artAbort) state.artAbort.abort();
  if (state.artURL) URL.revokeObjectURL(state.artURL);
  state.artURL = null; state.art = null;
  $('art').removeAttribute('src');
  renderer.setArt(null);
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  try { await img.decode(); } catch (e) { URL.revokeObjectURL(url); return; }
  state.artURL = url;
  setArtImage(img, url);
}

async function loadTrack({ arrayBuffer = null, name = '', buffer = null, meta = null, lrcText = null }) {
  const token = ++state.token;
  cancelAnalyses();
  if (lyr.abort) lyr.abort.abort();
  engine.resume();
  const tags = meta || (arrayBuffer ? readTags(arrayBuffer, name) : { title: name || 'Untitled', artist: '' });
  try {
    if (!buffer) {
      showProgress('Decoding audio', 0.02);
      buffer = await engine.decode(arrayBuffer);
    }
  } catch (e) {
    hideProgress();
    toast('This file could not be decoded by your browser.', { err: true });
    return;
  }
  if (token !== state.token) return;

  state.analysis = null;
  conductor.setAnalysis(null);
  timeline.setAnalysis(null);
  timeline.setDuration(buffer.duration);
  $('tDur').textContent = fmtTime(buffer.duration);
  $('songmap').innerHTML = '<span class="muted">Mapping the song…</span>';
  state.track = { title: tags.title, artist: tags.artist, album: tags.album, duration: buffer.duration, fromTags: tags.fromTags };
  setTrackMeta(tags.title, tags.artist);
  await setArtFromBlob(tags.picture || null);
  autoPalette();

  lyr.raw = null; lyr.offset = 0; lyr.liveT0 = null;
  offsetCtl.set(0);
  rebuildLyrics();
  $('results').innerHTML = '';
  lyricR.setTitleCard({ title: tags.title, artist: tags.artist, t0: 0.15 });

  engine.loadBuffer(buffer);
  enterPlayer(false);
  director.seed(`${tags.title}|${tags.artist}|${Math.round(buffer.duration)}`);
  director.start(conductor.f, 'INTRO');
  engine.play();
  setTimeout(() => {
    if (engine.ctx && engine.ctx.state !== 'running') {
      toast('Click anywhere to start the audio');
      addEventListener('pointerdown', () => engine.resume(), { once: true });
    }
  }, 600);

  resolveLyrics(tags, lrcText, buffer.duration, token);
  if (!tags.picture) lookupArt({ title: tags.title, artist: tags.artist, album: tags.album, duration: buffer.duration }, token);

  // offline song map
  showProgress('Reading the song', 0.05);
  try {
    const t0 = performance.now();
    const a = await analyzeBuffer(buffer, (p, stage) => { if (token === state.token) showProgress(stage || 'Analysing', p); });
    if (token !== state.token) return;
    state.analysis = a;
    conductor.setAnalysis(a);
    timeline.setAnalysis(a);
    if (!state.art && settings.palette === 'auto') autoPalette();
    rebuildLyrics();
    renderSongMap(a);
    hideProgress();
    const secs = a.sections.length;
    const bpm = a.hasBeat ? `${Math.round(a.bpm)} BPM · ` : '';
    toast(`${bpm}${a.key ? a.key.name : ''} · ${secs} section${secs === 1 ? '' : 's'}${a.drops.length ? ` · ${a.drops.length} drop${a.drops.length === 1 ? '' : 's'}` : ''} — mapped in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  } catch (e) {
    if (e.message === 'cancelled' || token !== state.token) return;
    console.error(e);
    hideProgress();
    toast('Song analysis failed — running on live analysis only.', { err: true });
  }
}

function renderSongMap(a) {
  const box = $('songmap');
  box.innerHTML = '';
  for (const s of a.sections) {
    const row = document.createElement('div');
    row.className = 'sec';
    row.innerHTML = `<b>${s.label}</b><div class="bar" style="width:${Math.max(6, s.energy * 100).toFixed(0)}%"></div><span>${fmtTime(s.start)}</span>`;
    row.style.cursor = 'pointer';
    row.addEventListener('click', () => { engine.seek(s.start); conductor.resync(engine.heardTime); });
    box.appendChild(row);
  }
}

async function openFiles(files) {
  const list = [...files];
  const audio = list.find((f) => /^audio\//.test(f.type) || /\.(mp3|wav|flac|m4a|aac|ogg|oga|opus|webm|aiff?)$/i.test(f.name));
  const lrc = list.find((f) => /\.(lrc|txt)$/i.test(f.name));
  if (!audio && lrc) {
    if (engine.mode === 'none') { toast('Load a track first, then its .lrc'); return; }
    loadLrcFile(lrc);
    return;
  }
  if (!audio) { toast('That doesn’t look like an audio file.', { err: true }); return; }
  engine.resume();
  const ab = await audio.arrayBuffer();
  const lrcText = lrc ? await lrc.text() : null;
  await loadTrack({ arrayBuffer: ab, name: audio.name, lrcText });
}

async function loadLrcFile(file) {
  const text = await file.text();
  if (applyLyrics(parseLRC(text).lines, file.name)) toast('Lyrics loaded');
  else toast('No timestamps found in that file.', { err: true });
}

async function loadDemo() {
  engine.resume();
  showProgress('Loading demo', 0.02);
  try {
    const [ab, lrc] = await Promise.all([
      fetch('assets/demo/signal.mp3').then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }),
      fetch('assets/demo/signal.lrc').then((r) => (r.ok ? r.text() : demoLRC())).catch(() => demoLRC()),
    ]);
    await loadTrack({ arrayBuffer: ab, name: 'signal.mp3', lrcText: lrc });
  } catch (e) {
    // offline / file:// — synthesise the track in the browser instead
    showProgress('Synthesising demo', 0.1);
    const buffer = await renderDemo();
    await loadTrack({ buffer, meta: { ...DEMO_META, picture: null }, lrcText: demoLRC() });
  }
}

async function startLive(kind) {
  try {
    if (kind === 'tab') await engine.useTab(); else await engine.useMic();
  } catch (e) {
    if (e && e.name === 'NotAllowedError') toast('Permission was denied.', { err: true });
    else toast(e.message || 'Could not start capture.', { err: true });
    return;
  }
  state.token++;
  cancelAnalyses();
  state.analysis = null;
  conductor.setAnalysis(null);
  state.track = { title: kind === 'tab' ? 'Tab audio' : 'Microphone', artist: 'Live input', duration: 0 };
  setTrackMeta('', '');
  $('title').textContent = state.track.title;
  $('artist').textContent = 'Live · real-time analysis';
  $('liveLabel').textContent = kind === 'tab' ? 'LIVE · TAB AUDIO — click to stop' : 'LIVE · MICROPHONE — click to stop';
  await setArtFromBlob(null);
  autoPalette();
  lyr.liveT0 = null;
  lyricR.setTitleCard(null);
  $('songmap').innerHTML = '<span class="muted">Live input: structure is estimated in real time.</span>';
  enterPlayer(true);
  director.seed(kind + Date.now());
  director.start(conductor.f, 'LIVE');
  toast(kind === 'tab' ? 'Listening to the shared tab' : 'Listening to the microphone');
}
engine.addEventListener('liveended', () => { exitToLanding(); toast('Capture ended'); });

// ---------------------------------------------------------------- recording
async function startRecording(whole = false) {
  if (state.recording || $('btnRec').hidden) return;
  if (!recordingSupported()) { toast('Video recording is not supported in this browser.', { err: true }); return; }
  if (engine.mode === 'none') { toast('Load a track first'); return; }
  state.recording = true;
  resize();
  if (whole && engine.mode === 'file') {
    engine.seek(0);
    conductor.resync(0);
    director.seed(`${state.track.title}|${state.track.artist}|${Math.round(engine.duration)}`);
    director.start(conductor.f, 'INTRO');
    await engine.play();
    state.exportWhole = true;
  } else if (engine.mode === 'file' && !engine.playing) await engine.play();
  try { recorder.start(); } catch (e) {
    state.recording = false; resize();
    toast(e.message, { err: true });
    return;
  }
  body.classList.add('recording');
  $('recBadge').hidden = false;
  toast(whole ? 'Exporting the whole song in real time — keep this tab visible' : 'Recording — press R to stop');
}

async function stopRecording() {
  if (!state.recording) return;
  const res = await recorder.stop();
  state.recording = false; state.exportWhole = false;
  body.classList.remove('recording');
  $('recBadge').hidden = true;
  resize();
  if (res && res.blob.size) {
    const base = (state.track && state.track.title ? state.track.title : 'visua').replace(/[\\/:*?"<>|]+/g, '').slice(0, 80);
    const mb = (res.blob.size / 1048576).toFixed(1);
    const out = await saveFile(res.blob, `${base} - VISUA ${settings.aspect.replace(':', 'x')}.${res.ext}`);
    if (out === 'saved' || out === 'started') toast(`Saved ${mb} MB ${res.ext.toUpperCase()}`);
    else if (out === 'declined') toast('Export cancelled');
    else toast('The video could not be saved here.', { err: true });
  }
}
function toggleRecording() { return state.recording ? stopRecording() : startRecording(false); }

engine.addEventListener('ended', () => {
  if (state.exportWhole) stopRecording();
});
engine.addEventListener('state', () => body.classList.toggle('playing', engine.playing && engine.mode === 'file'));

// ---------------------------------------------------------------- controls
const SCENE_NAMES = Object.keys(SCENES);
const sceneBox = $('scenes');
const sceneButtons = {};
function addSceneChip(name, label, cls = '') {
  const b = document.createElement('button');
  b.className = 'chip ' + cls;
  b.textContent = label;
  b.addEventListener('click', () => chooseScene(name));
  sceneBox.appendChild(b);
  sceneButtons[name] = b;
}
addSceneChip('AUTO', 'AUTO', 'auto');
SCENE_NAMES.forEach((n, i) => { addSceneChip(n, n); sceneButtons[n].title = `${n} (${i + 1})`; });
function chooseScene(name) {
  if (name === 'AUTO') {
    setAuto(true);
    const f = conductor.f;
    director.go(director.pick(f.hasMap ? f.sectionLabel : 'LIVE'), 'fade', 1, f.t);
  } else {
    setAuto(false);
    renderer.setScene(name, 'glitch', 0.6);
  }
  refreshScenes();
}
let lastScene = '';
function refreshScenes() {
  sceneButtons.AUTO.classList.toggle('on', settings.auto);
  for (const n of SCENE_NAMES) {
    sceneButtons[n].classList.toggle('on', !settings.auto && renderer.currentName === n);
    sceneButtons[n].classList.toggle('live', settings.auto && renderer.currentName === n);
  }
  lastScene = renderer.currentName;
}
function setAuto(v) {
  settings.auto = v; director.auto = v; autoCtl.set(v); persist(); refreshScenes();
}

const LYRIC_STYLES = [['edit', 'EDIT'], ['karaoke', 'KARAOKE'], ['minimal', 'MINIMAL'], ['off', 'OFF']];
function setLyricStyle(v) {
  settings.lyricStyle = v;
  lyricR.enabled = v !== 'off';
  if (v !== 'off') lyricR.setStyle(v);
  lyricSegA.set(v); lyricSegB.set(v);
  persist();
}
const lyricSegA = seg($('lyricSeg'), LYRIC_STYLES, settings.lyricStyle, setLyricStyle);
const lyricSegB = seg($('lyricSeg2'), LYRIC_STYLES, settings.lyricStyle, setLyricStyle);
seg($('fontSeg'), Object.entries(LYRIC_FONTS).map(([k, F]) => [k, F.label.toUpperCase()]), settings.lyricFont, (v) => { settings.lyricFont = v; lyricR.setFont(v); persist(); });
range($('optLSize'), settings.lyricSize, (v) => { settings.lyricSize = v; lyricR.setSize(v); persist(); }, $('oLSize'), (v) => `${Math.round(v * 100)}%`);
const fmtOff = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)} s`;
const offsetCtl = range($('optLOff'), 0, (v) => { lyr.offset = v; }, $('oLOff'), fmtOff);
function nudgeOffset(d) { lyr.offset = Math.max(-2, Math.min(2, +(lyr.offset + d).toFixed(3))); offsetCtl.set(lyr.offset); toast(`Lyrics ${fmtOff(lyr.offset)}`, { ms: 900 }); }
$('offMinus').addEventListener('click', () => nudgeOffset(-0.05));
$('offPlus').addEventListener('click', () => nudgeOffset(0.05));
$('btnLiveSync').addEventListener('click', () => {
  if (!engine.ctx) return;
  lyr.liveT0 = engine.ctx.currentTime;
  toast(lyr.raw ? 'Lyrics synced to now' : 'Synced — now load lyrics for this song');
});
$('btnSearch').addEventListener('click', manualSearch);
for (const id of ['qTitle', 'qArtist']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') manualSearch(); });
$('btnLoadLrc').addEventListener('click', () => $('lrcFile').click());
$('lrcFile').addEventListener('change', (e) => { if (e.target.files[0]) loadLrcFile(e.target.files[0]); e.target.value = ''; });
$('btnClearLyrics').addEventListener('click', clearLyrics);

// palettes
const palBox = $('palettes');
const palButtons = {};
function addPal(id, name, colors) {
  const b = document.createElement('button');
  b.className = 'pal';
  b.innerHTML = colors ? `<div class="sw">${colors.slice(1).map((c) => `<i style="background:${c}"></i>`).join('')}</div>` : '<div class="sw auto"></div>';
  b.appendChild(document.createTextNode(name));
  b.addEventListener('click', () => {
    settings.palette = id; persist();
    Object.entries(palButtons).forEach(([k, el]) => el.classList.toggle('on', k === id));
    autoPalette();
  });
  palBox.appendChild(b);
  palButtons[id] = b;
}
addPal('auto', 'Auto', null);
for (const [id, p] of Object.entries(PRESETS)) addPal(id, p.name, p.colors);
palButtons[settings.palette]?.classList.add('on');

const autoCtl = toggle($('optAuto'), settings.auto, (v) => setAuto(v));
toggle($('optOnline'), settings.online, (v) => { settings.online = v; persist(); });
toggle($('optCuts'), settings.cuts, (v) => { settings.cuts = v; director.cameraCuts = v; persist(); });
const pct = (v) => `${Math.round(v * 100)}%`;
range($('optFx'), settings.fx, (v) => { settings.fx = v; persist(); }, $('oFx'), pct);
range($('optBloom'), settings.bloom, (v) => { settings.bloom = v; persist(); }, $('oBloom'), pct);
range($('optChroma'), settings.chroma, (v) => { settings.chroma = v; persist(); }, $('oChroma'), pct);
range($('optGrain'), settings.grain, (v) => { settings.grain = v; persist(); }, $('oGrain'), pct);
toggle($('optTrails'), settings.trails, (v) => { settings.trails = v; persist(); });
toggle($('optGlitch'), settings.glitch, (v) => { settings.glitch = v; persist(); });
toggle($('optLetterbox'), settings.letterbox, (v) => { settings.letterbox = v; persist(); });
toggle($('optReduce'), settings.reduceFlash, (v) => { settings.reduceFlash = v; persist(); });
seg($('qualitySeg'), [['low', 'LOW'], ['medium', 'MEDIUM'], ['high', 'HIGH']], settings.quality, (v) => { settings.quality = v; renderer.setQuality(v); persist(); });
seg($('resSeg'), [['720', '720p'], ['1080', '1080p'], ['1440', '1440p'], ['native', 'NATIVE']], settings.maxRes, (v) => { settings.maxRes = v; resize(); persist(); });
range($('optSens'), settings.sens, (v) => { settings.sens = v; conductor.sensitivity = v; persist(); }, $('oSens'), pct);
range($('optAv'), settings.av, (v) => { settings.av = v; engine.userOffset = v; persist(); }, $('oAv'), (v) => `${v >= 0 ? '+' : '−'}${Math.round(Math.abs(v) * 1000)} ms`);
seg($('aspectSeg'), Object.entries(ASPECTS).map(([k, A]) => [k, A.label]), settings.aspect, (v) => { settings.aspect = v; persist(); if (state.recording) resize(); });

// transport
$('btnPlay').addEventListener('click', () => engine.toggle());
const volCtl = range($('vol'), settings.volume, (v) => {
  settings.volume = v; settings.muted = v === 0; engine.volume = v; body.classList.toggle('muted', settings.muted); persist();
});
function toggleMute() {
  settings.muted = !settings.muted;
  engine.volume = settings.muted ? 0 : settings.volume || 0.9;
  if (!settings.muted && !settings.volume) { settings.volume = 0.9; volCtl.set(0.9); }
  body.classList.toggle('muted', settings.muted);
  persist();
}
$('btnMute').addEventListener('click', toggleMute);
$('livePill').addEventListener('click', () => { engine.stopAll(); engine.mode = 'none'; exitToLanding(); });
$('btnRec').addEventListener('click', toggleRecording);
$('btnRec2').addEventListener('click', () => { closeDrawer(); startRecording(false); });
$('btnExportSong').addEventListener('click', () => {
  if (engine.mode !== 'file') { toast('Export needs a loaded file'); return; }
  closeDrawer(); startRecording(true);
});
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}
$('btnFull').addEventListener('click', toggleFullscreen);

// drawer
const drawer = $('drawer');
function openDrawer(tab) {
  drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false');
  if (tab) selectTab(tab);
}
function closeDrawer() { drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); }
function selectTab(tab) {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === tab));
}
$('btnSettings').addEventListener('click', () => (drawer.classList.contains('open') ? closeDrawer() : openDrawer()));
$('btnCloseDrawer').addEventListener('click', closeDrawer);
document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tab)));

// entry points
$('btnOpen').addEventListener('click', () => $('file').click());
$('btnOpen2').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', (e) => { if (e.target.files.length) openFiles(e.target.files); e.target.value = ''; });
$('btnDemo').addEventListener('click', loadDemo);
$('btnTab').addEventListener('click', () => startLive('tab'));
$('btnTab2').addEventListener('click', () => startLive('tab'));
$('btnMic').addEventListener('click', () => startLive('mic'));
$('btnMic2').addEventListener('click', () => startLive('mic'));
// Hide inputs this browser or embedding frame does not allow.
const policy = document.featurePolicy || document.permissionsPolicy;
const allowed = (feat) => !policy || !policy.allowsFeature || policy.allowsFeature(feat);
if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia || !allowed('display-capture')) { $('btnTab').hidden = true; $('btnTab2').hidden = true; }
if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !allowed('microphone')) { $('btnMic').hidden = true; $('btnMic2').hidden = true; }
canSave().then((ok) => {
  if (ok) return;
  for (const id of ['btnRec', 'btnRec2', 'btnExportSong']) $(id).hidden = true;
  document.querySelector('[data-tab=export]').hidden = true;
});

// drag & drop
let dragDepth = 0;
addEventListener('dragenter', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { dragDepth++; $('dragOverlay').hidden = false; $('dropzone').classList.add('over'); } });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('dragOverlay').hidden = true; $('dropzone').classList.remove('over'); } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0; $('dragOverlay').hidden = true; $('dropzone').classList.remove('over');
  if (e.dataTransfer.files.length) openFiles(e.dataTransfer.files);
});

// keyboard
addEventListener('keydown', (e) => {
  if (e.target.closest && e.target.closest('input, textarea')) { if (e.key === 'Escape') e.target.blur(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  poke();
  if (k === ' ') { e.preventDefault(); if (engine.mode === 'file') engine.toggle(); }
  else if (k === 'ArrowRight' || k === 'ArrowLeft') {
    if (engine.mode !== 'file') return;
    e.preventDefault();
    const d = (k === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 15 : 5);
    engine.seek(engine.currentTime + d); conductor.resync(engine.heardTime);
  } else if (/^[1-6]$/.test(k)) chooseScene(SCENE_NAMES[+k - 1]);
  else if (k === 'a' || k === 'A' || k === '0') chooseScene('AUTO');
  else if (k === 'l' || k === 'L') {
    const order = LYRIC_STYLES.map((x) => x[0]);
    const v = order[(order.indexOf(settings.lyricStyle) + 1) % order.length];
    setLyricStyle(v); toast(`Lyrics: ${v.toUpperCase()}`, { ms: 1000 });
  } else if (k === 'f' || k === 'F') toggleFullscreen();
  else if (k === 'h' || k === 'H') body.classList.toggle('hide-ui');
  else if (k === 'r' || k === 'R') toggleRecording();
  else if (k === 's' || k === 'S') (drawer.classList.contains('open') ? closeDrawer() : openDrawer());
  else if (k === 'm' || k === 'M') toggleMute();
  else if (k === '[') nudgeOffset(-0.05);
  else if (k === ']') nudgeOffset(0.05);
  else if (k === 'Escape') { closeDrawer(); body.classList.remove('hide-ui'); }
});

// auto-hide chrome
let idleTimer = 0, overUI = false;
function poke() {
  body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (engine.mode !== 'none' && !overUI && !drawer.classList.contains('open') && (engine.playing || engine.mode === 'live')) body.classList.add('idle');
  }, 2600);
}
for (const el of [$('dock'), drawer, document.querySelector('.top')]) {
  el.addEventListener('pointerenter', () => { overUI = true; poke(); });
  el.addEventListener('pointerleave', () => { overUI = false; poke(); });
}
addEventListener('pointermove', poke, { passive: true });
addEventListener('pointerdown', poke, { passive: true });

// ---------------------------------------------------------------- loop
let last = performance.now();
let uiAcc = 0, colorAcc = 1;
function frame(now) {
  requestAnimationFrame(frame);
  let dt = (now - last) / 1000;
  last = now;
  if (!(dt > 0)) dt = 1 / 60;
  dt = Math.min(dt, 0.1);

  palette.update(dt);
  const f = conductor.update(dt);
  director.update(f);

  const visible = lyricR.draw(lyricTime(), f);
  renderer.uploadLyrics(lyricR.canvas, visible, lyricR.style);
  renderer.render(f, dt);

  colorAcc += dt;
  if (colorAcc > 0.2) { colorAcc = 0; syncColors(); }
  if (!body.classList.contains('landing')) {
    if (engine.mode === 'file') {
      const t = engine.currentTime;
      timeline.draw(t);
      uiAcc += dt;
      if (uiAcc > 0.25) { uiAcc = 0; $('tCur').textContent = fmtTime(t); }
    }
    if (!body.classList.contains('idle') || state.recording) hud.update(f, state.analysis);
    if (renderer.currentName !== lastScene) refreshScenes();
    if (state.recording) $('recTime').textContent = `REC ${fmtTime(recorder.elapsed)}`;
  }
}
syncColors();
refreshScenes();
requestAnimationFrame(frame);

// Debug / automation handle.
window.visua = { engine, analyzer, conductor, renderer, director, lyricR, palette, settings, state, loadDemo, loadTrack, startRecording, stopRecording };
if (new URLSearchParams(location.search).has('demo')) loadDemo();
