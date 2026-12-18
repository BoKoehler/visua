// Audio I/O: decoded-file playback with sample-accurate clock, microphone and tab/system capture.

export class AudioEngine extends EventTarget {
  constructor() {
    super();
    this.ctx = null;
    this.mode = 'none'; // 'none' | 'file' | 'live'
    this.buffer = null;
    this.source = null;
    this.playing = false;
    this._startCtxTime = 0;
    this._pausedAt = 0;
    this.liveStream = null;
    this.liveNode = null;
    this.userOffset = 0; // seconds; positive = visuals later
    this._volume = 0.9;
  }

  ensureContext() {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;
    this.sampleRate = ctx.sampleRate;

    this.analyzerBus = ctx.createGain();
    this.analyserSpec = ctx.createAnalyser();
    this.analyserSpec.fftSize = 8192;
    this.analyserSpec.smoothingTimeConstant = 0;
    this.analyserSpec.minDecibels = -110;
    this.analyserSpec.maxDecibels = -10;
    this.analyserFast = ctx.createAnalyser();
    this.analyserFast.fftSize = 2048;
    this.analyserFast.smoothingTimeConstant = 0;
    this.analyserFast.minDecibels = -110;
    this.analyserFast.maxDecibels = -10;
    this.analyzerBus.connect(this.analyserSpec);
    this.analyzerBus.connect(this.analyserFast);

    this.master = ctx.createGain();
    this.master.gain.value = this._volume;
    this.master.connect(ctx.destination);
    this.recordDest = ctx.createMediaStreamDestination();
    this.recordBus = ctx.createGain();
    this.recordBus.connect(this.recordDest);
    return ctx;
  }

  async resume() {
    this.ensureContext();
    if (this.ctx.state !== 'running') {
      try { await this.ctx.resume(); } catch (e) { /* ignored */ }
    }
  }

  async decode(arrayBuffer) {
    this.ensureContext();
    return await this.ctx.decodeAudioData(arrayBuffer);
  }

  get latency() {
    if (!this.ctx) return 0;
    const l = (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0);
    return Number.isFinite(l) ? Math.min(l, 0.5) : 0;
  }

  get duration() { return this.buffer ? this.buffer.duration : 0; }

  // Position of the playhead in the track (what is being processed now).
  get currentTime() {
    if (this.mode !== 'file') return this.ctx ? this.ctx.currentTime : 0;
    if (!this.playing) return this._pausedAt;
    return Math.min(this.duration, this.ctx.currentTime - this._startCtxTime);
  }

  // Position the listener is actually hearing right now (compensates output latency + user offset).
  get heardTime() {
    if (this.mode !== 'file') return this.currentTime;
    const t = this.playing ? this.currentTime - this.latency - this.userOffset : this._pausedAt - this.userOffset;
    return Math.max(0, t);
  }

  set volume(v) {
    this._volume = v;
    if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }
  get volume() { return this._volume; }

  loadBuffer(buffer) {
    this.stopAll();
    this.buffer = buffer;
    this.mode = 'file';
    this._pausedAt = 0;
    this.dispatchEvent(new Event('load'));
  }

  _startSource(offset) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(this.analyzerBus);
    src.connect(this.master);
    src.connect(this.recordBus);
    src.onended = () => {
      if (this.source !== src) return;
      this.playing = false;
      this._pausedAt = this.duration;
      this.source = null;
      this.dispatchEvent(new Event('ended'));
      this.dispatchEvent(new Event('state'));
    };
    const when = ctx.currentTime + 0.005;
    src.start(when, offset);
    this._startCtxTime = when - offset;
    this.source = src;
  }

  async play() {
    if (this.mode !== 'file' || !this.buffer) return;
    await this.resume();
    if (this.playing) return;
    let at = this._pausedAt;
    if (at >= this.duration - 0.05) at = 0;
    this._startSource(at);
    this.playing = true;
    this.dispatchEvent(new Event('state'));
  }

  pause() {
    if (this.mode !== 'file' || !this.playing) return;
    this._pausedAt = this.currentTime;
    const s = this.source;
    this.source = null;
    try { s.stop(); } catch (e) { /* already stopped */ }
    s.disconnect();
    this.playing = false;
    this.dispatchEvent(new Event('state'));
  }

  toggle() { return this.playing ? this.pause() : this.play(); }

  seek(t) {
    if (this.mode !== 'file') return;
    t = Math.max(0, Math.min(this.duration - 0.01, t));
    if (this.playing) {
      const s = this.source;
      this.source = null;
      try { s.stop(); } catch (e) { /* */ }
      s.disconnect();
      this._startSource(t);
    } else {
      this._pausedAt = t;
    }
    this.dispatchEvent(new Event('seek'));
  }

  async useMic() {
    await this.resume();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    this._attachLive(stream, 'mic');
  }

  async useTab() {
    await this.resume();
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: 'include',
      selfBrowserSurface: 'exclude',
    });
    const audioTracks = stream.getAudioTracks();
    if (!audioTracks.length) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('No audio was shared. Tick “Share tab audio” / “Share system audio” in the picker.');
    }
    // We only need the sound; drop the video to save resources.
    stream.getVideoTracks().forEach((t) => t.stop());
    this._attachLive(new MediaStream(audioTracks), 'tab');
  }

  _attachLive(stream, kind) {
    this.stopAll();
    this.liveStream = stream;
    this.liveKind = kind;
    this.liveNode = this.ctx.createMediaStreamSource(stream);
    this.liveNode.connect(this.analyzerBus);
    this.liveNode.connect(this.recordBus);
    this.mode = 'live';
    this.playing = true;
    stream.getAudioTracks().forEach((t) => t.addEventListener('ended', () => {
      if (this.liveStream === stream) { this.stopAll(); this.dispatchEvent(new Event('liveended')); }
    }));
    this.dispatchEvent(new Event('state'));
  }

  stopAll() {
    if (this.source) {
      const s = this.source; this.source = null;
      try { s.stop(); } catch (e) { /* */ }
      s.disconnect();
    }
    if (this.liveNode) { this.liveNode.disconnect(); this.liveNode = null; }
    if (this.liveStream) { this.liveStream.getTracks().forEach((t) => t.stop()); this.liveStream = null; }
    this.playing = false;
    if (this.mode === 'live') this.mode = 'none';
  }
}
