// Minimal, fast WebGL2 toolkit: programs with typed uniform setters, render targets, ping-pong buffers.

export function createContext(canvas) {
  const gl = canvas.getContext('webgl2', {
    antialias: false,
    alpha: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
    desynchronized: false,
  });
  if (!gl) return null;
  const caps = {
    floatRT: !!gl.getExtension('EXT_color_buffer_float'),
    halfRT: !!gl.getExtension('EXT_color_buffer_half_float'),
    floatLinear: !!gl.getExtension('OES_texture_float_linear'),
    maxTex: gl.getParameter(gl.MAX_TEXTURE_SIZE),
  };
  gl.caps = caps;
  // Empty VAO for attribute-less fullscreen triangles / gl_VertexID driven draws.
  gl.emptyVAO = gl.createVertexArray();
  return gl;
}

const FULLSCREEN_VS = `#version 300 es
precision highp float;
out vec2 vUv;
void main(){
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
export { FULLSCREEN_VS };

function compile(gl, type, src, label) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || '';
    const lines = src.split('\n');
    const m = /ERROR: \d+:(\d+)/.exec(log);
    let ctx = '';
    if (m) {
      const ln = +m[1];
      ctx = lines.slice(Math.max(0, ln - 4), ln + 2).map((l, i) => `${Math.max(1, ln - 3) + i}: ${l}`).join('\n');
    }
    gl.deleteShader(sh);
    throw new Error(`[${label}] shader compile failed:\n${log}\n${ctx}`);
  }
  return sh;
}

export class Program {
  constructor(gl, vs, fs, label = 'program', opts = {}) {
    this.gl = gl;
    this.label = label;
    const p = gl.createProgram();
    const v = compile(gl, gl.VERTEX_SHADER, vs, label + ':vs');
    const f = compile(gl, gl.FRAGMENT_SHADER, fs, label + ':fs');
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    if (opts.transformFeedback) gl.transformFeedbackVaryings(p, opts.transformFeedback, gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(`[${label}] link failed: ${gl.getProgramInfoLog(p)}`);
    }
    gl.deleteShader(v);
    gl.deleteShader(f);
    this.program = p;
    this.uniforms = {};
    this.samplers = {};
    let unit = 0;
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      let name = info.name;
      const isArray = name.endsWith('[0]');
      if (isArray) name = name.slice(0, -3);
      const loc = gl.getUniformLocation(p, info.name);
      const u = { loc, type: info.type, size: info.size, isArray };
      if (info.type === gl.SAMPLER_2D || info.type === gl.SAMPLER_3D || info.type === gl.SAMPLER_2D_ARRAY || info.type === gl.SAMPLER_CUBE) {
        u.unit = unit++;
        this.samplers[name] = u;
      }
      this.uniforms[name] = u;
    }
    gl.useProgram(p);
    for (const k in this.samplers) gl.uniform1i(this.samplers[k].loc, this.samplers[k].unit);
  }

  use() {
    this.gl.useProgram(this.program);
    return this;
  }

  // Set uniforms by name. Unknown names are ignored (lets callers push a shared block).
  set(values) {
    const gl = this.gl;
    for (const name in values) {
      const u = this.uniforms[name];
      if (!u) continue;
      const v = values[name];
      switch (u.type) {
        case gl.FLOAT: u.isArray ? gl.uniform1fv(u.loc, v) : gl.uniform1f(u.loc, v); break;
        case gl.FLOAT_VEC2: gl.uniform2fv(u.loc, v); break;
        case gl.FLOAT_VEC3: gl.uniform3fv(u.loc, v); break;
        case gl.FLOAT_VEC4: gl.uniform4fv(u.loc, v); break;
        case gl.INT: case gl.BOOL: u.isArray ? gl.uniform1iv(u.loc, v) : gl.uniform1i(u.loc, v); break;
        case gl.INT_VEC2: gl.uniform2iv(u.loc, v); break;
        case gl.FLOAT_MAT3: gl.uniformMatrix3fv(u.loc, false, v); break;
        case gl.FLOAT_MAT4: gl.uniformMatrix4fv(u.loc, false, v); break;
        case gl.SAMPLER_2D: case gl.SAMPLER_3D: case gl.SAMPLER_2D_ARRAY: case gl.SAMPLER_CUBE: {
          gl.activeTexture(gl.TEXTURE0 + u.unit);
          const tex = v && v.tex ? v.tex : v;
          const target = u.type === gl.SAMPLER_3D ? gl.TEXTURE_3D : u.type === gl.SAMPLER_2D_ARRAY ? gl.TEXTURE_2D_ARRAY : u.type === gl.SAMPLER_CUBE ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D;
          gl.bindTexture(target, tex);
          break;
        }
        default: break;
      }
    }
    return this;
  }

  dispose() { this.gl.deleteProgram(this.program); }
}

export function createTexture(gl, w, h, opts = {}) {
  const {
    internalFormat = gl.RGBA8,
    format = gl.RGBA,
    type = gl.UNSIGNED_BYTE,
    filter = gl.LINEAR,
    wrap = gl.CLAMP_TO_EDGE,
    data = null,
    mipmap = false,
  } = opts;
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmap ? gl.LINEAR_MIPMAP_LINEAR : filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  return tex;
}

// Pick the best HDR format this device can render into.
export function hdrFormat(gl, channels = 4) {
  const c = gl.caps;
  if (c.floatRT || c.halfRT) {
    if (channels === 1) return { internalFormat: gl.R16F, format: gl.RED, type: gl.HALF_FLOAT };
    if (channels === 2) return { internalFormat: gl.RG16F, format: gl.RG, type: gl.HALF_FLOAT };
    return { internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT };
  }
  return { internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE };
}

export class RenderTarget {
  // attachments: array of texture option objects (MRT supported)
  constructor(gl, w, h, attachments) {
    this.gl = gl;
    this.attachDefs = Array.isArray(attachments) ? attachments : [attachments || {}];
    this.resize(w, h, true);
  }
  resize(w, h, force = false) {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    if (!force && w === this.w && h === this.h) return false;
    const gl = this.gl;
    this.disposeGL();
    this.w = w; this.h = h;
    this.fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    this.textures = this.attachDefs.map((def, i) => {
      const t = createTexture(gl, w, h, def);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0);
      return t;
    });
    this.tex = this.textures[0];
    if (this.textures.length > 1) gl.drawBuffers(this.textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    this.ok = status === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return true;
  }
  bind() {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.viewport(0, 0, this.w, this.h);
  }
  clear(r = 0, g = 0, b = 0, a = 1) {
    this.bind();
    this.gl.clearColor(r, g, b, a);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }
  disposeGL() {
    const gl = this.gl;
    if (this.fb) gl.deleteFramebuffer(this.fb);
    if (this.textures) this.textures.forEach((t) => gl.deleteTexture(t));
    this.fb = null; this.textures = null;
  }
  dispose() { this.disposeGL(); }
}

export class PingPong {
  constructor(gl, w, h, attachments) {
    this.a = new RenderTarget(gl, w, h, attachments);
    this.b = new RenderTarget(gl, w, h, attachments);
  }
  get read() { return this.a; }
  get write() { return this.b; }
  swap() { const t = this.a; this.a = this.b; this.b = t; }
  resize(w, h) { const r = this.a.resize(w, h); this.b.resize(w, h); return r; }
  get w() { return this.a.w; }
  get h() { return this.a.h; }
  dispose() { this.a.dispose(); this.b.dispose(); }
}

export function drawFullscreen(gl) {
  gl.bindVertexArray(gl.emptyVAO);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

export function bindScreen(gl, w, h) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, w, h);
}
