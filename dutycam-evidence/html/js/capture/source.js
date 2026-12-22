/**
 * Video sources for the recorder.
 *
 * GameViewSource — the FiveM game view. FiveM's NUI browser (CEF) replaces a
 * WebGL texture with the game's back buffer when the page uploads a 1×1
 * texture and then sets TEXTURE_WRAP_T to CLAMP_TO_EDGE → MIRRORED_REPEAT →
 * REPEAT (the "CfxTexture" technique used by FiveM's own screenshot-basic and
 * by the legacy Bonez evidence resource). It only works inside FiveM; in any
 * other browser the texture stays the 1×1 placeholder colour, which the
 * recorder detects as "no game view" instead of recording a blank video.
 *
 * TestPatternSource — development only (browser preview): an animated test
 * card, clearly labelled, so the recording pipeline can be exercised without
 * a game. It is never used in game.
 */

/** Placeholder pixel uploaded before the hook. Pure blue, so a failed hook is recognisable. */
export const PLACEHOLDER_RGB = [0, 0, 255];

const VS = `
attribute vec2 a_pos;
attribute vec2 a_uv;
varying vec2 v_uv;
void main() { v_uv = a_uv; gl_Position = vec4(a_pos, 0.0, 1.0); }`;

const FS = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_tex;
void main() { gl_FragColor = vec4(texture2D(u_tex, v_uv).rgb, 1.0); }`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`shader: ${gl.getShaderInfoLog(s)}`);
  return s;
}

export class GameViewSource {
  /**
   * @param {number} width   canvas width (the game view's aspect is kept by the caller)
   * @param {number} height
   */
  constructor(width, height) {
    this.kind = 'game';
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    const gl = this.canvas.getContext('webgl', {
      alpha: false, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: true, premultipliedAlpha: false, powerPreference: 'high-performance',
    });
    if (!gl) throw Object.assign(new Error('WebGL is not available'), { code: 'no_game_view' });
    this.gl = gl;

    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw Object.assign(new Error(`program: ${gl.getProgramInfoLog(prog)}`), { code: 'no_game_view' });
    gl.useProgram(prog);

    // Full-screen quad. v = 0 at the bottom, matching how the game texture
    // is laid out (same mapping as the legacy three.js plane).
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1, 0, 0,
      1, -1, 1, 0,
      -1, 1, 0, 1,
      1, 1, 1, 1,
    ]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'a_pos');
    const aUv = gl.getAttribLocation(prog, 'a_uv');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 16, 8);

    // The CfxTexture hook — order matters.
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(PLACEHOLDER_RGB));
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

    gl.uniform1i(gl.getUniformLocation(prog, 'u_tex'), 0);
    gl.viewport(0, 0, width, height);
    this.prog = prog; this.buf = buf; this.tex = tex;
  }

  /** Renders the current game frame into this.canvas. */
  draw() {
    const gl = this.gl;
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  destroy() {
    const gl = this.gl;
    if (!gl) return;
    gl.deleteTexture(this.tex);
    gl.deleteBuffer(this.buf);
    gl.deleteProgram(this.prog);
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    this.gl = null;
  }
}

export class TestPatternSource {
  constructor(width, height) {
    this.kind = 'test';
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.t0 = performance.now();
  }

  draw() {
    const { ctx, canvas } = this;
    const W = canvas.width;
    const H = canvas.height;
    const t = (performance.now() - this.t0) / 1000;
    const bars = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0'];
    bars.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect((i * W) / bars.length, 0, W / bars.length + 1, H * 0.7); });
    ctx.fillStyle = '#101317';
    ctx.fillRect(0, H * 0.7, W, H * 0.3);
    const x = ((Math.sin(t * 1.3) + 1) / 2) * (W - H * 0.2);
    ctx.fillStyle = '#f4c430';
    ctx.fillRect(x, H * 0.74, H * 0.2, H * 0.2);
    ctx.fillStyle = '#e7eaee';
    ctx.font = `700 ${Math.round(H * 0.05)}px Consolas, monospace`;
    ctx.textBaseline = 'middle';
    ctx.fillText('DUTYCAM DEV TEST PATTERN — NOT GAME FOOTAGE', W * 0.04, H * 0.35);
    ctx.fillText(`t = ${t.toFixed(2)} s`, W * 0.04, H * 0.45);
  }

  destroy() {}
}
