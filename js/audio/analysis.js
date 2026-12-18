// Main-thread wrapper around the analysis worker.

let worker = null;
let seq = 0;
const pending = new Map();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./analysis-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (ev) => {
    const { id, progress, stage, result, error } = ev.data;
    const p = pending.get(id);
    if (!p) return;
    if (progress !== undefined) { p.onProgress && p.onProgress(progress, stage); return; }
    pending.delete(id);
    if (error) p.reject(new Error(error)); else p.resolve(result);
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || 'Analysis worker failed'));
    pending.clear();
  };
  return worker;
}

export function analyzeBuffer(buffer, onProgress) {
  const n = buffer.length;
  const mono = new Float32Array(n);
  const ch = buffer.numberOfChannels;
  for (let c = 0; c < ch; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += d[i] / ch;
  }
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    getWorker().postMessage({ id, samples: mono, sampleRate: buffer.sampleRate }, [mono.buffer]);
  });
}

// Cancel in-flight work for a superseded track: easiest is to drop listeners.
export function cancelAnalyses() {
  for (const [id, p] of pending) { p.reject(new Error('cancelled')); pending.delete(id); }
}
