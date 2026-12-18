// Metadata reader: ID3v2.2/2.3/2.4 (incl. APIC art, USLT lyrics, SYLT synced lyrics),
// FLAC Vorbis comments + PICTURE, and MP4/M4A ilst atoms. Falls back to parsing the filename.

const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return s; };
const utf8 = new TextDecoder('utf-8');
const utf16le = new TextDecoder('utf-16le');
const utf16be = (() => { try { return new TextDecoder('utf-16be'); } catch (e) { return null; } })();

function decodeText(enc, b) {
  let s;
  if (enc === 0) s = latin1(b);
  else if (enc === 3) s = utf8.decode(b);
  else if (enc === 1) {
    if (b[0] === 0xfe && b[1] === 0xff) s = utf16be ? utf16be.decode(b.subarray(2)) : '';
    else if (b[0] === 0xff && b[1] === 0xfe) s = utf16le.decode(b.subarray(2));
    else s = utf16le.decode(b);
  } else if (enc === 2) s = utf16be ? utf16be.decode(b) : '';
  else s = latin1(b);
  return s.replace(/\u0000+$/g, '').replace(/^\uFEFF/, '');
}

// find terminator for the encoding, returns index after terminator
function termEnd(b, start, enc) {
  if (enc === 1 || enc === 2) {
    for (let i = start; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return [i, i + 2];
    return [b.length, b.length];
  }
  for (let i = start; i < b.length; i++) if (b[i] === 0) return [i, i + 1];
  return [b.length, b.length];
}

const syncsafe = (b, o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
const be32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const le32 = (b, o) => b[o] + (b[o + 1] << 8) + (b[o + 2] << 16) + ((b[o + 3] << 24) >>> 0);

function unsync(b) {
  const out = new Uint8Array(b.length);
  let j = 0;
  for (let i = 0; i < b.length; i++) { out[j++] = b[i]; if (b[i] === 0xff && b[i + 1] === 0x00) i++; }
  return out.subarray(0, j);
}

function parseID3(bytes) {
  if (latin1(bytes.subarray(0, 3)) !== 'ID3') return null;
  const ver = bytes[3];
  const flags = bytes[5];
  const size = syncsafe(bytes, 6);
  let body = bytes.subarray(10, Math.min(bytes.length, 10 + size));
  if (flags & 0x80 && ver < 4) body = unsync(body);
  let pos = 0;
  if (flags & 0x40) pos += ver === 4 ? syncsafe(body, 0) : be32(body, 0) + 4;
  const out = {};
  const hdr = ver === 2 ? 6 : 10;
  while (pos + hdr <= body.length) {
    const id = latin1(body.subarray(pos, pos + (ver === 2 ? 3 : 4)));
    if (!/^[A-Z0-9]{3,4}$/.test(id)) break;
    let fsize, fflags = 0;
    if (ver === 2) fsize = (body[pos + 3] << 16) | (body[pos + 4] << 8) | body[pos + 5];
    else if (ver === 4) { fsize = syncsafe(body, pos + 4); fflags = (body[pos + 8] << 8) | body[pos + 9]; }
    else { fsize = be32(body, pos + 4); fflags = (body[pos + 8] << 8) | body[pos + 9]; }
    let data = body.subarray(pos + hdr, pos + hdr + fsize);
    pos += hdr + fsize;
    if (!fsize) continue;
    if (ver === 4) {
      if (fflags & 0x0001) data = data.subarray(4);
      if (fflags & 0x0002) data = unsync(data);
    }
    try {
      switch (id) {
        case 'TIT2': case 'TT2': out.title = decodeText(data[0], data.subarray(1)); break;
        case 'TPE1': case 'TP1': out.artist = decodeText(data[0], data.subarray(1)); break;
        case 'TALB': case 'TAL': out.album = decodeText(data[0], data.subarray(1)); break;
        case 'APIC': case 'PIC': {
          if (out.picture && out.pictureType === 3) break;
          const enc = data[0];
          let p = 1, mime;
          if (id === 'PIC') { const fmt = latin1(data.subarray(1, 4)).toLowerCase(); mime = fmt === 'png' ? 'image/png' : 'image/jpeg'; p = 4; }
          else { const [e, n] = termEnd(data, 1, 0); mime = latin1(data.subarray(1, e)) || 'image/jpeg'; p = n; }
          const ptype = data[p]; p++;
          const [, after] = termEnd(data, p, enc);
          if (!mime.includes('/')) mime = 'image/' + mime.toLowerCase();
          out.picture = new Blob([data.slice(after)], { type: mime });
          out.pictureType = ptype;
          break;
        }
        case 'USLT': case 'ULT': {
          const enc = data[0];
          const [, after] = termEnd(data, 4, enc);
          out.lyrics = decodeText(enc, data.subarray(after));
          break;
        }
        case 'SYLT': case 'SLT': {
          const enc = data[0];
          const fmt = data[4];
          let [, p] = termEnd(data, 6, enc);
          const items = [];
          while (p < data.length) {
            const [e, n] = termEnd(data, p, enc);
            const text = decodeText(enc, data.subarray(p, e));
            if (n + 4 > data.length) break;
            const ts = be32(data, n);
            items.push({ text, t: fmt === 2 ? ts / 1000 : null });
            p = n + 4;
          }
          if (items.length && items[0].t !== null) out.synced = items;
          break;
        }
        default: break;
      }
    } catch (e) { /* malformed frame: skip */ }
  }
  return out;
}

function parseFLAC(bytes) {
  let p = 0;
  if (latin1(bytes.subarray(0, 3)) === 'ID3') p = 10 + syncsafe(bytes, 6);
  if (latin1(bytes.subarray(p, p + 4)) !== 'fLaC') return null;
  p += 4;
  const out = {};
  for (;;) {
    if (p + 4 > bytes.length) break;
    const h = bytes[p], type = h & 0x7f, last = h & 0x80;
    const len = (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3];
    const d = bytes.subarray(p + 4, p + 4 + len);
    if (type === 4) {
      let q = 0;
      const vlen = le32(d, q); q += 4 + vlen;
      const n = le32(d, q); q += 4;
      for (let i = 0; i < n && q < d.length; i++) {
        const l = le32(d, q); q += 4;
        const kv = utf8.decode(d.subarray(q, q + l)); q += l;
        const eq = kv.indexOf('=');
        const k = kv.slice(0, eq).toUpperCase(), v = kv.slice(eq + 1);
        if (k === 'TITLE') out.title = v;
        else if (k === 'ARTIST' && !out.artist) out.artist = v;
        else if (k === 'ALBUM') out.album = v;
        else if (k === 'LYRICS' || k === 'UNSYNCEDLYRICS') out.lyrics = v;
      }
    } else if (type === 6 && !out.picture) {
      let q = 4;
      const ml = be32(d, q); q += 4;
      const mime = latin1(d.subarray(q, q + ml)); q += ml;
      const dl = be32(d, q); q += 4 + dl + 16;
      const len2 = be32(d, q); q += 4;
      out.picture = new Blob([d.slice(q, q + len2)], { type: mime || 'image/jpeg' });
    }
    p += 4 + len;
    if (last) break;
  }
  return out;
}

function parseMP4(bytes) {
  if (latin1(bytes.subarray(4, 8)) !== 'ftyp') return null;
  const out = {};
  const CONTAINERS = new Set(['moov', 'udta', 'meta', 'ilst', 'trak', 'mdia']);
  const walk = (start, end, depth) => {
    let p = start;
    while (p + 8 <= end) {
      let size = be32(bytes, p);
      const type = latin1(bytes.subarray(p + 4, p + 8));
      let hdr = 8;
      if (size === 1) { size = be32(bytes, p + 12) + be32(bytes, p + 8) * 4294967296; hdr = 16; }
      else if (size === 0) size = end - p;
      if (size < 8) break;
      const a = p + hdr, b = Math.min(end, p + size);
      if (CONTAINERS.has(type) && depth < 6) walk(type === 'meta' ? a + 4 : a, b, depth + 1);
      else if (depth >= 3 && (type.charCodeAt(0) === 0xa9 || type === 'covr' || type === 'aART')) {
        // item -> data atom
        let q = a;
        while (q + 16 <= b) {
          const ds = be32(bytes, q);
          if (latin1(bytes.subarray(q + 4, q + 8)) === 'data') {
            const kind = be32(bytes, q + 8) & 0xffffff;
            const payload = bytes.subarray(q + 16, q + ds);
            const key = type.slice(1);
            if (type === 'covr') { if (!out.picture) out.picture = new Blob([payload.slice()], { type: kind === 14 ? 'image/png' : 'image/jpeg' }); }
            else if (key === 'nam') out.title = utf8.decode(payload);
            else if (key === 'ART') out.artist = utf8.decode(payload);
            else if (type === 'aART' && !out.artist) out.artist = utf8.decode(payload);
            else if (key === 'alb') out.album = utf8.decode(payload);
            else if (key === 'lyr') out.lyrics = utf8.decode(payload);
          }
          if (ds < 8) break;
          q += ds;
        }
      }
      p += size;
    }
  };
  walk(0, bytes.length, 0);
  return out;
}

export function cleanTitle(s) {
  return String(s || '')
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/_/g, ' ')
    .replace(/\s*[([](official|lyrics?|lyric video|audio|video|visualizer|hd|hq|4k|explicit|clean|remaster(ed)?[^)\]]*)[^)\]]*[)\]]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseFilename(name) {
  const base = cleanTitle(name).replace(/^\d{1,3}\s*[-.]\s*/, '');
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base);
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { artist: '', title: base };
}

export function readTags(arrayBuffer, filename = '') {
  const bytes = new Uint8Array(arrayBuffer);
  let tags = null;
  try { tags = parseID3(bytes) || parseFLAC(bytes) || parseMP4(bytes); } catch (e) { tags = null; }
  tags = tags || {};
  const fromName = parseFilename(filename);
  return {
    title: (tags.title || fromName.title || 'Untitled').trim(),
    artist: (tags.artist || fromName.artist || '').trim(),
    album: (tags.album || '').trim(),
    picture: tags.picture || null,
    lyrics: tags.lyrics || null,
    synced: tags.synced || null,
    fromTags: !!(tags.title || tags.artist),
  };
}
