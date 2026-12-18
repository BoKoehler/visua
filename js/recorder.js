// Video export: captures the WebGL canvas (visual + lyrics, no UI) together with the playing audio
// into MP4 where the browser can encode it, WebM otherwise.

const TYPES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1.4d0028,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

export const ASPECTS = {
  '16:9': { w: 1920, h: 1080, label: '16:9' },
  '9:16': { w: 1080, h: 1920, label: '9:16' },
  '1:1': { w: 1080, h: 1080, label: '1:1' },
  screen: { w: 0, h: 0, label: 'SCREEN' },
};

export function recordingSupported() {
  return typeof MediaRecorder !== 'undefined' && !!HTMLCanvasElement.prototype.captureStream;
}

export class Recorder {
  constructor(canvas, audioStreamGetter) {
    this.canvas = canvas;
    this.getAudio = audioStreamGetter;
    this.rec = null;
    this.chunks = [];
    this.startedAt = 0;
    this.active = false;
  }

  get elapsed() { return this.active ? (performance.now() - this.startedAt) / 1000 : 0; }

  start() {
    if (this.active) return;
    if (!recordingSupported()) throw new Error('Recording is not supported in this browser.');
    const mime = TYPES.find((t) => MediaRecorder.isTypeSupported(t)) || '';
    const vstream = this.canvas.captureStream(60);
    const tracks = [...vstream.getVideoTracks()];
    const audio = this.getAudio();
    if (audio) tracks.push(...audio.getAudioTracks());
    const stream = new MediaStream(tracks);
    const px = this.canvas.width * this.canvas.height;
    const opts = { videoBitsPerSecond: Math.round(Math.min(40e6, Math.max(8e6, px * 9))), audioBitsPerSecond: 256000 };
    if (mime) opts.mimeType = mime;
    this.mime = mime || 'video/webm';
    this.rec = new MediaRecorder(stream, opts);
    this.chunks = [];
    this.vstream = vstream;
    this.rec.ondataavailable = (e) => { if (e.data && e.data.size) this.chunks.push(e.data); };
    this.done = new Promise((resolve) => { this.rec.onstop = () => resolve(); });
    this.rec.start(1000);
    this.startedAt = performance.now();
    this.active = true;
  }

  async stop() {
    if (!this.active) return null;
    this.active = false;
    this.rec.stop();
    await this.done;
    this.vstream.getTracks().forEach((t) => t.stop());
    const type = (this.mime || 'video/webm').split(';')[0];
    const blob = new Blob(this.chunks, { type });
    this.chunks = [];
    return { blob, ext: type.includes('mp4') ? 'mp4' : 'webm' };
  }
}

// When hosted where page downloads go through the host (window.claude "downloads" capability),
// saves are offered through it; elsewhere a plain <a download> is used.
let dlCap; // undefined = not known yet, null = unavailable
const hosted = typeof window !== 'undefined' && window.claude && typeof window.claude.use === 'function';
const dlReady = hosted
  ? window.claude.use('downloads').then((d) => { dlCap = d; return d; }, () => { dlCap = null; return null; })
  : Promise.resolve(undefined);

// Resolves true if this page can save files, false if it cannot (the export UI should hide).
export function canSave() { return dlReady.then((d) => !hosted || !!d); }

// Returns 'saved' | 'started' | 'declined' | 'failed'.
export async function saveFile(blob, name) {
  if (dlCap) {
    try { await dlCap.save({ filename: name, data: blob }); return 'saved'; }
    catch (e) { return e && e.code === 'declined' ? 'declined' : 'failed'; }
  }
  if (hosted) return 'failed';
  download(blob, name);
  return 'started';
}

export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 60000);
}
