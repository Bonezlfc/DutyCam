/**
 * Recorder: game view → 2D composite (crop + burned-in DutyCam overlay) →
 * MediaRecorder (WebM) → chunked upload. The server starts and stops it
 * (relayed by client/capture.lua) and is told honestly when something fails:
 * no game view, black frames, unsupported recorder — never a fake success.
 */
import { onMessage, post, inGame } from '../../shared/nui.js';
import { drawOverlay } from '../../shared/overlay-render.js';
import { GameViewSource, TestPatternSource, PLACEHOLDER_RGB } from './source.js';
import { Uploader } from './uploader.js';

const SAMPLE_MS = 500;
const NO_VIEW_MS = 3000;
const THUMB_W = 320;

const sessions = new Map(); // id -> CaptureSession
let devHooks = null;        // set by the browser preview (dev.js)

export function setDevHooks(h) { devHooks = h; }
export function activeCapture() { for (const s of sessions.values()) if (s.recording) return s; return null; }

function pickMime(codecs) {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const c of codecs || []) {
    const m = `video/webm;codecs=${c}`;
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return MediaRecorder.isTypeSupported('video/webm') ? 'video/webm' : null;
}

/**
 * Is the server's HTTP endpoint reachable? Gives up waiting after 3 s, but
 * never aborts the request and always reads the answer to the end, as a
 * precaution against FXServer's close-while-writing race (see
 * html/js/media.js).
 */
async function probeHttp(uploadUrl) {
  const base = uploadUrl.replace(/\/upload\/[^/]+$/, '');
  const ask = fetch(`${base}/ping`, { cache: 'no-store' })
    .then(async (res) => { await res.text(); return res.ok; })
    .catch(() => false);
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r(false), 3000); });
  try { return await Promise.race([ask, late]); } finally { clearTimeout(timer); }
}

class CaptureSession {
  constructor(msg) {
    this.id = msg.id;
    this.S = msg.settings || {};
    this.transportCfg = msg.transport || {};
    this.overlay = msg.overlay || null;
    this.logoImage = null;
    const sn = (msg.overlay && msg.overlay.serverNow) || msg.serverNow;
    this.offset = sn ? sn - Date.now() : 0;
    this.recording = false;
    this.finished = false;
    this.limited = false;
    this.frames = 0;
    this.samples = 0;
    this.blackSamples = 0;
    this.blackRun = 0;
    this.viewRun = 0;
    this.sawGame = false;
    this.thumb = null;
    this.goodRun = 0;
    this.failure = null;
    this.raf = 0;
    this.lastFrame = 0;
    this.lastSample = 0;
    this.startedAt = 0;
    this.stopRequested = false;
    if (this.overlay && this.overlay.logo) this.loadLogo(this.overlay.logo);
  }

  loadLogo(url) {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    this.logoImage = img;
  }

  updateOverlay(o) {
    if (!o) return;
    const logo = this.logoImage;
    if (o.serverNow) this.offset = o.serverNow - Date.now();
    this.overlay = Object.assign({}, this.overlay || {}, o);
    if (o.logo) this.loadLogo(o.logo); else this.logoImage = logo;
  }

  error(code, message, fatal) {
    post('capture:error', { id: this.id, code, message: String(message || '').slice(0, 280) });
    if (fatal) { this.failure = code; this.teardown(true); }
  }

  async start() {
    const S = this.S;
    const outH = S.height || 720;
    const outW = S.crop === 'square' ? outH : (S.width || 1280);
    const aspect = window.innerWidth > 0 && window.innerHeight > 0 ? window.innerWidth / window.innerHeight : 16 / 9;
    const srcH = outH;
    const srcW = Math.max(2, Math.round((outH * aspect) / 2) * 2);

    const mime = pickMime(S.codecs);
    if (!mime) { this.error('recorder_unsupported', 'MediaRecorder cannot record WebM in this client', true); return; }

    try {
      this.source = inGame ? new GameViewSource(srcW, srcH) : new TestPatternSource(srcW, srcH);
    } catch (e) {
      this.error(e.code || 'no_game_view', e.message, true);
      return;
    }

    // Centre "cover" crop from the source to the output aspect.
    const want = outW / outH;
    let sw = srcW; let sh = srcH;
    if (srcW / srcH > want) sw = Math.round(srcH * want); else sh = Math.round(srcW / want);
    this.crop = { sx: Math.round((srcW - sw) / 2), sy: Math.round((srcH - sh) / 2), sw, sh };

    this.canvas = document.createElement('canvas');
    this.canvas.width = outW;
    this.canvas.height = outH;
    this.ctx = this.canvas.getContext('2d', { alpha: false, desynchronized: true });
    this.sampler = document.createElement('canvas');
    this.sampler.width = 32;
    this.sampler.height = 18;
    this.sctx = this.sampler.getContext('2d', { willReadFrequently: true });
    const host = document.getElementById('capture');
    if (host) host.append(this.canvas);

    // Transport
    let transport = this.transportCfg.mode === 'game' || !this.transportCfg.url ? 'game' : 'http';
    if (this.transportCfg.mode === 'auto' && transport === 'http' && !(await probeHttp(this.transportCfg.url))) transport = 'game';
    if (this.finished) return;
    this.uploader = new Uploader({
      id: this.id, mode: this.transportCfg.mode === 'auto' ? 'auto' : transport, url: transport === 'http' ? this.transportCfg.url : null, token: this.transportCfg.token,
      onState: (st) => {
        if (st.halted && st.halted !== 'cancelled') {
          post('capture:error', { id: this.id, code: st.halted, message: `Upload stopped: ${st.halted}` });
          if (st.halted === 'size_limit_reached') this.limit();
        }
      },
    });
    this.transport = transport;

    // Recorder
    try {
      // Manual capture: one video frame per drawFrame(), so our own pacing
      // sets the frame rate. captureStream(fps) has its own limiter that drops
      // frames drawn a few ms early (measured: ~19.5 fps of 24 at 160 Hz).
      this.stream = this.canvas.captureStream(0);
      this.track = this.stream.getVideoTracks()[0];
      if (!this.track || typeof this.track.requestFrame !== 'function') {
        this.stream = this.canvas.captureStream(S.fps || 24);
        this.track = null;
      }
      const opts = { mimeType: mime, videoBitsPerSecond: S.bitrate || 2500000 };
      if (S.keyframeMs) opts.videoKeyFrameIntervalDuration = S.keyframeMs;
      this.rec = new MediaRecorder(this.stream, opts);
    } catch (e) {
      this.error('recorder_unsupported', e.message, true);
      return;
    }
    this.rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) this.uploader.push(ev.data); };
    this.rec.onerror = (ev) => this.error('recorder_error', (ev && ev.error && ev.error.message) || 'MediaRecorder error', true);
    this.rec.onstop = () => this.onRecorderStopped();

    this.drawFrame(performance.now());
    this.rec.start(S.chunkMs || 3000);
    this.recording = true;
    this.startedAt = performance.now();
    // Frame pacing: hold the configured fps on any display refresh rate.
    // Two clocks share one schedule: animation frames (smooth) and a timer
    // (keeps going when the browser throttles animation frames, which can
    // drop them to 1 per second). Whichever fires first draws the frame.
    const interval = 1000 / (S.fps || 24);
    let next = performance.now() + interval;
    const tick = (now) => {
      if (!this.recording || now + 1 < next) return;
      next += interval;
      if (now > next + interval) next = now + interval; // fell behind: resync, don't burst
      this.drawFrame(now);
    };
    this.loop = (now) => {
      if (!this.recording) return;
      this.raf = requestAnimationFrame(this.loop);
      tick(now);
    };
    this.raf = requestAnimationFrame(this.loop);
    this.watchdog = setInterval(() => tick(performance.now()), Math.max(8, Math.floor(interval / 3)));
    post('capture:started', { id: this.id, codec: mime, transport, width: outW, height: outH, fps: S.fps || 24, burnIn: !!S.burnIn, source: this.source.kind });
    if (devHooks && devHooks.onStart) devHooks.onStart(this);
  }

  drawFrame(now) {
    this.lastFrame = now;
    this.source.draw();
    const c = this.crop;
    this.ctx.drawImage(this.source.canvas, c.sx, c.sy, c.sw, c.sh, 0, 0, this.canvas.width, this.canvas.height);
    if (now - this.lastSample >= SAMPLE_MS) { this.lastSample = now; this.sample(); }
    if (this.S.burnIn && this.overlay) {
      const serverNow = Date.now() + this.offset;
      drawOverlay(this.ctx, Object.assign({}, this.overlay, { logoImage: this.logoImage }), {
        width: this.canvas.width, height: this.canvas.height, now: serverNow, blinkOn: Math.floor(serverNow / 500) % 2 === 0,
      });
    }
    if (this.track) this.track.requestFrame();
    this.frames++;
  }

  /** Checks the raw game view (before the overlay) for black or missing frames. */
  sample() {
    const { sctx, sampler } = this;
    sctx.drawImage(this.canvas, 0, 0, sampler.width, sampler.height);
    const d = sctx.getImageData(0, 0, sampler.width, sampler.height).data;
    let lum = 0; let placeholder = 0;
    const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) {
      lum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      if (Math.abs(d[i] - PLACEHOLDER_RGB[0]) < 6 && Math.abs(d[i + 1] - PLACEHOLDER_RGB[1]) < 6 && Math.abs(d[i + 2] - PLACEHOLDER_RGB[2]) < 6) placeholder++;
    }
    lum /= n;
    this.samples++;
    const black = lum < 6;
    const noView = placeholder / n > 0.98;
    if (black) this.blackSamples++;
    this.blackRun = black ? this.blackRun + SAMPLE_MS : 0;
    this.viewRun = noView ? this.viewRun + SAMPLE_MS : 0;
    if (!black && !noView) {
      this.sawGame = true;
      this.goodRun += SAMPLE_MS;
      if (!this.thumb && this.S.thumbnail !== false && this.goodRun >= 1000) this.makeThumb();
    } else this.goodRun = 0;

    if (!this.recording) return;
    if (noView && this.viewRun >= NO_VIEW_MS && !this.sawGame) {
      this.error('no_game_view', 'The game view could not be captured in this client', true);
    } else if (this.S.blackFrameCheck !== false && black && !this.sawGame && this.blackRun >= (this.S.blackFrameMs || 6000)) {
      this.error('black_frames', `The game view stayed black for ${Math.round(this.blackRun / 1000)} s`, true);
    }
  }

  makeThumb() {
    try {
      const t = document.createElement('canvas');
      t.width = THUMB_W;
      t.height = Math.round((THUMB_W * this.canvas.height) / this.canvas.width);
      t.getContext('2d', { alpha: false }).drawImage(this.canvas, 0, 0, t.width, t.height);
      this.thumb = t.toDataURL('image/jpeg', 0.72);
    } catch (e) { this.thumb = null; }
  }

  /** Server: stop recording (session ended). */
  stop() {
    this.stopRequested = true;
    if (this.recording) { this.stopRecorder(); return; }
    if (this.limited) this.complete();
  }

  /** Server: the size limit was reached — stop recording, complete on stop. */
  limit() {
    if (this.limited) return;
    this.limited = true;
    if (this.recording) this.stopRecorder();
  }

  stopRecorder() {
    this.recording = false;
    cancelAnimationFrame(this.raf);
    clearInterval(this.watchdog);
    this.durationMs = performance.now() - this.startedAt;
    if (!this.thumb && this.sawGame && this.S.thumbnail !== false) this.makeThumb();
    try { if (this.rec && this.rec.state !== 'inactive') this.rec.stop(); else this.onRecorderStopped(); } catch (e) { this.onRecorderStopped(); }
  }

  async onRecorderStopped() {
    if (this.failure || this.finished) return;
    if (this.limited && !this.stopRequested) { this.releaseMedia(); return; } // wait for the server's stop
    await this.complete();
  }

  async complete() {
    if (this.finished) return;
    this.finished = true;
    this.releaseMedia();
    if (this.uploader) await this.uploader.finish();
    post('capture:complete', {
      id: this.id,
      chunks: this.uploader ? this.uploader.produced : 0,
      droppedChunks: this.uploader ? this.uploader.produced - this.uploader.acked : 0,
      durationMs: Math.round(this.durationMs || 0),
      frames: this.frames,
      blackRatio: this.samples ? +(this.blackSamples / this.samples).toFixed(3) : null,
      thumb: this.thumb,
    });
    sessions.delete(this.id);
    if (devHooks && devHooks.onEnd) devHooks.onEnd(this);
  }

  releaseMedia() {
    if (this.stream) for (const tr of this.stream.getTracks()) tr.stop();
    if (this.source) this.source.destroy();
    if (this.canvas) this.canvas.remove();
    this.stream = null;
  }

  /** Server: abort (capture failed or session discarded). Nothing more is sent. */
  teardown(fromFailure) {
    this.recording = false;
    this.finished = true;
    cancelAnimationFrame(this.raf);
    clearInterval(this.watchdog);
    try { if (this.rec && this.rec.state !== 'inactive') this.rec.stop(); } catch (e) { /* ignore */ }
    if (this.uploader && !fromFailure) this.uploader.cancel();
    this.releaseMedia();
    sessions.delete(this.id);
    if (devHooks && devHooks.onEnd) devHooks.onEnd(this);
  }
}

export function initCapture() {
  onMessage('capture:start', (m) => {
    if (!m.id || sessions.has(m.id)) return;
    // A new recording replaces an active one (normally the old one already stopped).
    for (const s of sessions.values()) if (s.recording) s.stop();
    const s = new CaptureSession(m);
    sessions.set(m.id, s);
    s.start().catch((e) => s.error('recorder_error', e && e.message, true));
  });
  onMessage('capture:stop', (m) => { const s = sessions.get(m.id); if (s) s.stop(); });
  onMessage('capture:limit', (m) => { const s = sessions.get(m.id); if (s) s.limit(); });
  onMessage('capture:abort', (m) => { const s = sessions.get(m.id); if (s) s.teardown(false); });
  onMessage('capture:ack', (m) => { const s = sessions.get(m.id); if (s && s.uploader) s.uploader.handleAck(m); });
  onMessage('capture:overlay', (m) => { const s = sessions.get(m.id); if (s) s.updateOverlay(m.overlay); });
}
