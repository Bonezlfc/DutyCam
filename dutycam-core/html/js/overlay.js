/**
 * On-screen overlay: a full-viewport canvas redrawn once per second (clock)
 * and at the profile's blink rate while recording. Nothing runs per frame.
 */
import { drawOverlay } from '../shared/overlay-render.js';

const logoCache = new Map();

export function loadLogo(file) {
  if (!file) return null;
  if (logoCache.has(file)) return logoCache.get(file);
  const img = new Image();
  img.decoding = 'async';
  img.src = new URL(`../assets/logos/${file}`, import.meta.url).href;
  logoCache.set(file, img);
  return img;
}

export class OverlayView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.model = null;
    this.visible = false;
    this.offset = 0;
    this.blinkOn = true;
    this.timer = null;
    this.blinkTimer = null;
    this.resize = this.resize.bind(this);
    window.addEventListener('resize', this.resize);
    this.resize();
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(window.innerWidth * dpr);
    this.canvas.height = Math.round(window.innerHeight * dpr);
    this.draw();
  }

  setModel(model, serverTime) {
    this.model = model;
    if (serverTime) this.offset = serverTime - Date.now();
    if (model && model.profile) model.logoImage = loadLogo(model.profile.logo);
    if (model && model.logoImage && !model.logoImage.complete) model.logoImage.onload = () => this.draw();
    this.schedule();
    this.draw();
  }

  setVisible(v) {
    this.visible = !!v;
    this.canvas.style.opacity = this.visible ? '1' : '0';
    this.schedule();
    this.draw();
  }

  recording() {
    const r = this.model && this.model.recording;
    return !!r && (r.state === 'recording' || r.state === 'stopping');
  }

  schedule() {
    clearTimeout(this.timer);
    clearInterval(this.blinkTimer);
    this.timer = null;
    this.blinkTimer = null;
    if (!this.visible || !this.model) return;
    const tick = () => {
      this.draw();
      const now = Date.now() + this.offset;
      this.timer = setTimeout(tick, 1000 - (now % 1000) + 5);
    };
    tick();
    if (this.recording()) {
      const half = Math.max(100, ((this.model.profile && this.model.profile.blinkMs) || 900) / 2);
      this.blinkTimer = setInterval(() => { this.blinkOn = !this.blinkOn; this.draw(); }, half);
    } else {
      this.blinkOn = true;
    }
  }

  draw() {
    const { ctx, canvas } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!this.visible || !this.model) return;
    drawOverlay(ctx, this.model, { width: canvas.width, height: canvas.height, now: Date.now() + this.offset, blinkOn: this.blinkOn });
  }
}
