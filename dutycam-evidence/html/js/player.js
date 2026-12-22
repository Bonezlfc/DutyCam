/**
 * Evidence video player: frame-accurate-enough controls for review, speed,
 * bookmark markers on the timeline and keyboard shortcuts.
 *
 * Keys (when no text field has focus): Space play/pause · ←/→ 5 s ·
 * , and . one frame (paused) · B bookmark · F full window.
 */
import { h, icon, formatDuration } from '../shared/dom.js';
import { t } from './ui.js';

const SPEEDS = [0.25, 0.5, 1, 1.5, 2];

export class Player {
  /**
   * @param {object} o { durationMs, fps, canBookmark, onBookmark(ms), onError() }
   */
  constructor(o) {
    this.o = o;
    this.fps = o.fps || 24;
    this.bookmarks = [];
    this.video = h('video', { playsInline: true, preload: 'auto', disablePictureInPicture: true });
    this.video.muted = true;
    this.state = h('div.ev-player__state');
    this.played = h('div.ev-timeline__played');
    this.buffered = h('div.ev-timeline__buffered');
    this.knob = h('div.ev-timeline__knob');
    this.marks = h('div');
    this.timeline = h('div.ev-timeline', { role: 'slider', tabindex: '0', 'aria-label': 'Timeline' },
      h('div.ev-timeline__track', this.buffered, this.played), this.marks, this.knob);
    this.time = h('span.ev-controls__time', '0:00 / 0:00');
    this.playBtn = h('button.dc-btn.dc-btn--icon', { type: 'button', 'aria-label': t('ui_play') }, icon('play'));
    this.speed = h('select.dc-select', { 'aria-label': t('ui_speed') }, SPEEDS.map((s) => h('option', { value: String(s), selected: s === 1 }, `${s}×`)));
    const btn = (name, label, fn) => h('button.dc-btn.dc-btn--ghost.dc-btn--icon', { type: 'button', title: label, 'aria-label': label, on: { click: fn } }, icon(name));
    this.bmBtn = o.canBookmark ? h('button.dc-btn.dc-btn--sm', { type: 'button', on: { click: () => this.o.onBookmark && this.o.onBookmark(this.currentMs()) } }, icon('bookmark'), t('ui_add_bookmark')) : null;

    this.controls = h('div.ev-controls',
      this.timeline,
      h('div.ev-controls__row',
        this.playBtn,
        btn('chevronLeft', t('ui_frame_back'), () => this.skip(-5000)),
        btn('chevronRight', t('ui_frame_forward'), () => this.skip(5000)),
        this.time,
        h('span.ev-controls__grow'),
        this.bmBtn,
        this.speed,
        btn('fullscreen', t('ui_fullscreen'), () => this.toggleFull())));
    this.el = h('div.ev-player', this.video, this.state, this.controls);
    this.setState('loading', t('ui_loading_video'));

    this.playBtn.addEventListener('click', () => this.toggle());
    this.video.addEventListener('click', () => this.toggle());
    this.speed.addEventListener('change', () => { this.video.playbackRate = Number(this.speed.value); });
    for (const ev of ['timeupdate', 'durationchange', 'progress', 'seeked', 'loadedmetadata']) this.video.addEventListener(ev, () => this.render());
    this.video.addEventListener('play', () => this.syncPlay());
    this.video.addEventListener('pause', () => this.syncPlay());
    this.video.addEventListener('error', () => { if (this.o.onError) this.o.onError(this.video.error); });
    this.video.addEventListener('loadeddata', () => this.setState(null));

    let dragging = false;
    const seekFrom = (ev) => {
      const r = this.timeline.getBoundingClientRect();
      const f = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
      this.seek(f * this.durationMs());
    };
    this.timeline.addEventListener('pointerdown', (ev) => { if (ev.target.closest('.ev-timeline__mark')) return; dragging = true; this.timeline.setPointerCapture(ev.pointerId); seekFrom(ev); });
    this.timeline.addEventListener('pointermove', (ev) => { if (dragging) seekFrom(ev); });
    this.timeline.addEventListener('pointerup', () => { dragging = false; });
    this.timeline.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowLeft') { this.skip(-5000); ev.preventDefault(); }
      if (ev.key === 'ArrowRight') { this.skip(5000); ev.preventDefault(); }
    });

    this.onKey = (ev) => {
      if (!this.el.isConnected) return;
      const tag = ev.target && ev.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (ev.target && ev.target.isContentEditable)) return;
      if (document.getElementById('modal-root') && !document.getElementById('modal-root').hidden) return;
      const k = ev.key;
      if (k === ' ') { this.toggle(); ev.preventDefault(); }
      else if (k === 'ArrowLeft' && ev.target !== this.timeline) { this.skip(-5000); ev.preventDefault(); }
      else if (k === 'ArrowRight' && ev.target !== this.timeline) { this.skip(5000); ev.preventDefault(); }
      else if (k === ',') this.step(-1);
      else if (k === '.') this.step(1);
      else if ((k === 'b' || k === 'B') && this.bmBtn) this.bmBtn.click();
      else if (k === 'f' || k === 'F') this.toggleFull();
    };
    document.addEventListener('keydown', this.onKey);
  }

  setState(kind, text, extra) {
    const s = this.state;
    while (s.firstChild) s.removeChild(s.firstChild);
    if (!kind) { s.hidden = true; return; }
    s.hidden = false;
    if (kind === 'loading') s.append(h('div.ev-spinner'));
    else s.append(icon(kind === 'error' ? 'error' : kind));
    s.append(h('div', text));
    if (extra) s.append(extra);
  }

  setSource(url) {
    this.video.src = url;
    this.video.load();
  }

  durationMs() {
    const d = this.video.duration;
    return Number.isFinite(d) && d > 0 ? d * 1000 : (this.o.durationMs || 0);
  }
  currentMs() { return Math.round(this.video.currentTime * 1000); }

  seek(ms) {
    const max = this.durationMs();
    this.video.currentTime = Math.min(Math.max(0, ms), max || ms) / 1000;
    this.render();
  }
  skip(ms) { this.seek(this.currentMs() + ms); }
  step(frames) {
    this.video.pause();
    this.seek(this.currentMs() + (frames * 1000) / this.fps);
  }
  toggle() {
    if (this.video.paused) this.video.play().catch(() => {});
    else this.video.pause();
  }
  toggleFull() { this.el.classList.toggle('is-full'); }

  syncPlay() {
    const playing = !this.video.paused;
    this.playBtn.replaceChildren(icon(playing ? 'pause' : 'play'));
    this.playBtn.setAttribute('aria-label', playing ? t('ui_pause') : t('ui_play'));
  }

  setBookmarks(list) {
    this.bookmarks = list || [];
    this.renderMarks();
  }

  renderMarks() {
    const d = this.durationMs();
    this.marks.replaceChildren();
    if (!d) return;
    for (const b of this.bookmarks) {
      const m = h('button.ev-timeline__mark', { type: 'button', title: `${formatDuration(b.t)} · ${b.label}`, on: { click: (ev) => { ev.stopPropagation(); this.seek(b.t); } } });
      m.style.left = `${Math.min(100, (b.t / d) * 100)}%`;
      this.marks.append(m);
    }
  }

  render() {
    const d = this.durationMs();
    const c = this.video.currentTime * 1000;
    const f = d ? Math.min(1, c / d) : 0;
    this.played.style.width = `${f * 100}%`;
    this.knob.style.left = `${f * 100}%`;
    const b = this.video.buffered;
    if (b && b.length && d) this.buffered.style.width = `${Math.min(100, (b.end(b.length - 1) * 1000 / d) * 100)}%`;
    this.time.textContent = `${formatDuration(c)} / ${formatDuration(d)}`;
    this.timeline.setAttribute('aria-valuenow', String(Math.round(c / 1000)));
    if (this.marks.childElementCount !== this.bookmarks.length) this.renderMarks();
  }

  destroy() {
    document.removeEventListener('keydown', this.onKey);
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
  }
}
