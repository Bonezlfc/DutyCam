/**
 * DutyCam settings menu. Every change is validated by the server; the UI
 * applies it optimistically for the live preview and shows the server's
 * answer. Settings the server enforces are shown with a lock and disabled.
 */
import { h, clear, icon, brandLogo, debounce, formatDuration } from '../shared/dom.js';
import { request, post } from '../shared/nui.js';
import { drawOverlay } from '../shared/overlay-render.js';
import { loadLogo } from './overlay.js';
import { play } from './audio.js';

const TABS = [
  { id: 'camera', icon: 'camera' },
  { id: 'display', icon: 'display' },
  { id: 'audio', icon: 'audio' },
  { id: 'recording', icon: 'trigger' },
  { id: 'officer', icon: 'officer' },
  { id: 'duty', icon: 'duty' },
  { id: 'about', icon: 'info' },
];
const FIELDS = ['datetime', 'device', 'unit', 'officer', 'department', 'status', 'trigger', 'community'];
const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

export class Settings {
  constructor(root, app) {
    this.root = root;
    this.app = app;              // { init, state, t(key, vars) }
    this.tab = 'camera';
    this.open = false;
    this.pending = {};           // optimistic preference changes
    this.status = '';
    this.saveNow = debounce(() => this.flushPrefs(), 350);
    this.tickTimer = null;
    document.addEventListener('keydown', (e) => {
      if (this.open && e.key === 'Escape') { e.preventDefault(); this.close(); }
    });
  }

  t(key, vars) { return this.app.t(key, vars); }
  get init() { return this.app.init; }
  get state() { return this.app.state; }
  get config() { return this.init.config; }
  get perms() { return this.init.perms || {}; }

  show(tab) {
    if (tab && TABS.some((x) => x.id === tab)) this.tab = tab;
    this.open = true;
    this.render();
    this.tickTimer = setInterval(() => this.tick(), 1000);
  }

  close() {
    if (!this.open) return;
    this.saveNow.flush();
    this.open = false;
    clearInterval(this.tickTimer);
    clear(this.root);
    post('close');
  }

  hide() {
    this.open = false;
    clearInterval(this.tickTimer);
    clear(this.root);
  }

  /** Server sent a new state. */
  update() {
    if (!this.open) return;
    // Drop optimistic values the server has confirmed.
    const stored = this.state.storedPrefs || {};
    for (const k of Object.keys(this.pending)) {
      if (k !== 'show' && k !== 'triggers' && stored[k] === this.pending[k]) delete this.pending[k];
    }
    const active = document.activeElement;
    if (active && this.root.contains(active) && active.tagName === 'INPUT' && active.type === 'text') {
      this.renderHeader();
      return; // do not wipe what the officer is typing
    }
    this.render();
  }

  // ── Preferences model ─────────────────────────────────────────────────

  stored(key) {
    if (key in this.pending) return this.pending[key];
    const s = this.state.storedPrefs || {};
    if (s[key] !== undefined) return s[key];
    return this.config.preferences[key].default;
  }

  storedShow(field) {
    const pend = this.pending.show || {};
    if (pend[field] !== undefined) return pend[field];
    return this.state.prefs.show[field];
  }

  locked(key) { return !!(this.config.locks && this.config.locks[key]); }

  setPref(key, value) {
    if (key === 'show' || key === 'triggers') this.pending[key] = Object.assign({}, this.pending[key] || {}, value);
    else this.pending[key] = value;
    this.setStatus(this.t('ui_saving'));
    this.saveNow();
    this.renderPreview();
  }

  async flushPrefs() {
    const changes = this.pending;
    if (!Object.keys(changes).length) return;
    const r = await request('prefs', { changes });
    if (r.ok && !(r.rejected && r.rejected.length)) this.setStatus(this.t('ui_saved'), 'ok');
    else this.setStatus(r.message || this.t('settings_rejected'), 'warn');
    this.pending = {};
    this.render();
  }

  /** Effective prefs for the preview (server value + pending changes). */
  previewPrefs() {
    const p = Object.assign({}, this.state.prefs);
    const profiles = this.config.profiles;
    const dept = this.currentDepartment();
    const choice = this.stored('profile');
    let profile = choice === 'department' || !profiles[choice] ? (dept ? dept.defaultProfile : p.profile) : choice;
    if (!profiles[profile]) profile = p.profile;
    p.profile = profile;
    const prof = profiles[profile];
    const pos = this.stored('position');
    p.position = pos === 'profile' || !prof.positions.includes(pos) ? prof.defaultPosition : pos;
    for (const k of ['scale', 'offsetX', 'offsetY', 'volume']) p[k] = this.stored(k);
    const df = this.stored('dateFormat'); p.dateFormat = df === 'profile' ? prof.dateFormat : df;
    const tf = this.stored('timeFormat'); p.timeFormat = tf === 'profile' ? prof.timeFormat : tf;
    p.timezone = this.stored('timezone');
    p.show = Object.assign({}, p.show, this.pending.show || {});
    return p;
  }

  currentDepartment() {
    const id = this.state.department;
    return (this.config.departments || []).find((d) => d.id === id) || null;
  }

  // ── Rendering ─────────────────────────────────────────────────────────

  render() {
    clear(this.root);
    this.header = h('header.st-header');
    this.statusEl = h('span.st-status');
    this.content = h('div.st-content', { role: 'tabpanel' });
    const nav = h('nav.st-nav', { role: 'tablist', 'aria-orientation': 'vertical' },
      TABS.filter((tab) => this.tabVisible(tab.id)).map((tab) => h('button.st-nav__item', {
        role: 'tab', 'aria-selected': String(tab.id === this.tab), type: 'button',
        on: { click: () => { this.saveNow.flush(); this.tab = tab.id; this.render(); } },
      }, icon(tab.icon), h('span', this.t(`ui_tab_${tab.id}`)))));
    const dialog = h('section.st-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': this.t('ui_title') },
      this.header,
      h('div.st-body', nav, this.content),
      h('footer.st-footer',
        this.statusEl,
        ['display', 'audio'].includes(this.tab) && this.perms.settings
          ? h('button.dc-btn.dc-btn--ghost.dc-btn--sm', { type: 'button', on: { click: () => this.reset() } }, icon('refresh'), this.t('ui_reset'))
          : null));
    this.root.appendChild(h('div.st-scrim', { on: { mousedown: (e) => { if (e.target === e.currentTarget) this.close(); } } }, dialog));
    this.renderHeader();
    this.renderTab();
    this.setStatus(this.status, this.statusKind);
  }

  tabVisible(id) {
    if (id === 'display' || id === 'audio') return !!this.perms.settings;
    if (id === 'duty') return !!this.perms.duty || this.state.duty.onDuty;
    return true;
  }

  renderHeader() {
    if (!this.header) return;
    const st = this.state;
    const rec = st.recording && (st.recording.state === 'recording' || st.recording.state === 'stopping');
    clear(this.header).append(...[
      h('div.st-brand', brandLogo('dutycam-wordmark-white', 'DutyCam', 'st-brand__logo'), h('div.st-brand__sub', this.t('ui_title'))),
      h('div.st-header__status',
        rec ? h('span.dc-badge.dc-badge--rec', h('span.dc-dot.dc-dot--pulse'), `${this.t('ui_state_recording')} ${formatDuration(this.app.now() - st.recording.startedAt)}`)
          : st.camera.active ? h('span.dc-badge.dc-badge--ok', h('span.dc-dot'), this.t('ui_state_ready'))
            : h('span.dc-badge', h('span.dc-dot'), this.t('ui_state_off')),
        st.duty.onDuty ? h('span.dc-badge.dc-badge--accent', (this.currentDepartment() || {}).abbreviation || this.t('ui_tab_duty')) : null),
      h('button.dc-btn.dc-btn--ghost.dc-btn--icon', { type: 'button', title: this.t('ui_close'), 'aria-label': this.t('ui_close'), on: { click: () => this.close() } }, icon('close'))].filter(Boolean));
  }

  tick() {
    if (!this.open) return;
    const r = this.state.recording;
    if (r && (r.state === 'recording' || r.state === 'stopping')) {
      this.renderHeader();
      if (this.tab === 'camera') this.renderTab();
    }
    if (this.tab === 'display') this.renderPreview();
  }

  setStatus(text, kind) {
    this.status = text || '';
    this.statusKind = kind;
    if (!this.statusEl) return;
    this.statusEl.textContent = this.status;
    this.statusEl.dataset.kind = kind || '';
  }

  async reset() {
    if (!window.confirm(this.t('ui_reset_confirm'))) return;
    this.pending = {};
    const r = await request('prefs', { reset: true });
    this.setStatus(r.ok ? this.t('ui_saved') : (r.message || ''), r.ok ? 'ok' : 'warn');
  }

  renderTab() {
    clear(this.content);
    const fn = {
      camera: () => this.tabCamera(), display: () => this.tabDisplay(), audio: () => this.tabAudio(),
      recording: () => this.tabRecording(), officer: () => this.tabOfficer(), duty: () => this.tabDuty(), about: () => this.tabAbout(),
    }[this.tab];
    // Element.append() would print null/false as text — drop optional parts.
    this.content.append(h('h2.st-title', this.t(`ui_tab_${this.tab}`)), ...[].concat(fn()).filter(Boolean));
  }

  // ── Controls ──────────────────────────────────────────────────────────

  field(title, hint, control, locked, stack) {
    return h(`div.dc-field${stack ? '.dc-field--stack' : ''}`,
      h('div.dc-field__label',
        h('span.dc-field__title', title, locked ? h('span.dc-lock', { title: this.t('ui_locked') }, icon('lock'), this.t('ui_locked')) : null),
        hint ? h('span.dc-field__hint', hint) : null),
      h('div.dc-field__control', control));
  }

  toggle(checked, disabled, onChange, label) {
    return h('label.dc-switch', { title: label || '' },
      h('input', { type: 'checkbox', checked: !!checked, disabled: !!disabled, 'aria-label': label || '', on: { change: (e) => onChange(e.target.checked) } }),
      h('span'));
  }

  seg(options, value, disabled, onChange) {
    return h('div.dc-seg', { role: 'group' }, options.map((o) => h('button', {
      type: 'button', 'aria-pressed': String(o.value === value), disabled: !!disabled,
      on: { click: () => { if (o.value !== value) onChange(o.value); } },
    }, o.label)));
  }

  select(options, value, disabled, onChange, label) {
    return h('select.dc-select', { disabled: !!disabled, 'aria-label': label || '', style: { minWidth: '12rem' }, on: { change: (e) => onChange(e.target.value) } },
      options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
  }

  range(min, max, step, value, disabled, onChange, format, label) {
    const out = h('span.dc-field__value', format(value));
    const input = h('input.dc-range', { type: 'range', min, max, step, value, disabled: !!disabled, 'aria-label': label || '', style: { width: '12rem' } });
    const fill = () => input.style.setProperty('--fill', `${((input.value - min) / (max - min)) * 100}%`);
    fill();
    input.addEventListener('input', () => { fill(); out.textContent = format(Number(input.value)); onChange(Number(input.value), false); });
    input.addEventListener('change', () => onChange(Number(input.value), true));
    return [input, out];
  }

  // ── Tabs ──────────────────────────────────────────────────────────────

  tabCamera() {
    const st = this.state;
    const r = st.recording || { state: 'idle' };
    const recording = r.state === 'recording' || r.state === 'stopping';
    let title; let kind;
    if (recording && r.state === 'stopping' && r.stopAt) { title = this.t('ui_state_stopping', { seconds: Math.max(0, Math.ceil((r.stopAt - this.app.now()) / 1000)) }); kind = 'rec'; }
    else if (recording) { title = this.t('ui_state_recording'); kind = 'rec'; }
    else if (st.camera.active) { title = this.t('ui_state_ready'); kind = 'ok'; }
    else { title = this.t('ui_state_off'); kind = 'off'; }

    const card = h('div.st-statecard', { dataset: { kind } },
      h('div.st-statecard__icon', icon(recording ? 'record' : 'camera')),
      h('div.st-statecard__main',
        h('div.st-statecard__title', title),
        recording ? h('div.st-statecard__time.dc-mono', formatDuration(this.app.now() - r.startedAt)) : null,
        h('div.st-statecard__meta',
          recording && r.triggers ? r.triggers.map((x) => h('span.dc-badge', x.label)) : null,
          st.incident ? h('span.dc-badge.dc-badge--info', icon('link'), st.incident.id) : null)));

    const canPower = this.perms.use;
    const buttons = h('div.st-actions',
      h(`button.dc-btn${st.camera.active ? '' : '.dc-btn--primary'}`, { type: 'button', disabled: !canPower, on: { click: () => post('camera', { action: 'toggle' }) } },
        icon('camera'), st.camera.active ? this.t('ui_power_off') : this.t('ui_power_on')),
      recording
        ? h('button.dc-btn', { type: 'button', disabled: !this.perms.recordStop, on: { click: () => post('record', { action: 'stop' }) } }, icon('pause'), this.t('ui_stop_recording'))
        : h('button.dc-btn.dc-btn--danger', { type: 'button', disabled: !this.perms.recordStart, on: { click: () => post('record', { action: 'start' }) } }, icon('record'), this.t('ui_start_recording')));

    return [
      card,
      buttons,
      h('div.st-note', { dataset: { kind: st.evidence ? 'ok' : 'warn' } }, icon(st.evidence ? 'shield' : 'alert'), st.evidence ? this.t('ui_evidence_connected') : this.t('ui_evidence_missing')),
      this.keybindsCard(),
    ];
  }

  keybindsCard() {
    const c = this.config.commands;
    const k = this.config.keybinds;
    const row = (label, cmd, key) => (cmd ? h('div.st-keyrow', h('span', label), h('span.st-keyrow__keys', key ? h('kbd.dc-kbd', key) : null, h('code.dc-mono.dc-faint', `/${cmd}`))) : null);
    return h('div.dc-card.st-keys',
      h('h3.dc-section-title', this.t('ui_keybinds')),
      row(this.t('cmd_settings'), c.settings, k.settings),
      row(this.t('cmd_camera'), c.toggleCamera, k.toggleCamera),
      row(this.t('cmd_record'), c.record, k.record),
      row(this.t('cmd_duty'), c.duty, null),
      h('p.dc-field__hint', this.t('ui_keybinds_hint')));
  }

  tabDisplay() {
    const P = this.config.preferences;
    const prefs = this.previewPrefs();
    const prof = this.config.profiles[prefs.profile];
    this.previewCanvas = h('canvas.st-preview__canvas', { width: 960, height: 540, 'aria-label': this.t('ui_preview') });
    const preview = h('figure.st-preview', this.previewCanvas, h('figcaption', this.t('ui_preview')));
    setTimeout(() => this.renderPreview(), 0);

    const dept = this.currentDepartment();
    const allowed = dept ? dept.profiles : Object.keys(this.config.profiles);
    const profileChoice = this.stored('profile');
    const cards = h('div.st-profiles', [{ id: 'department', label: this.t('ui_profile_department'), description: dept ? this.config.profiles[dept.defaultProfile].label : '' }]
      .concat(allowed.map((id) => ({ id, label: this.config.profiles[id].label, description: this.config.profiles[id].description })))
      .map((p) => h('button.st-profile', {
        type: 'button', 'aria-pressed': String(profileChoice === p.id), disabled: this.locked('profile'),
        on: { click: () => this.setPref('profile', p.id) },
      }, h('span.st-profile__name', p.label), h('span.st-profile__desc', p.description || ''))));

    const isBar = prof.layout === 'bar';
    const posOptions = isBar ? ['top', 'bottom'] : CORNERS.filter((c) => prof.positions.includes(c));
    const positions = h('div', { class: isBar ? 'st-pos st-pos--bar' : 'st-pos' },
      posOptions.map((pos) => h('button.st-pos__btn', {
        type: 'button', title: pos, 'aria-label': pos, 'aria-pressed': String(prefs.position === pos),
        disabled: this.locked('position'), dataset: { pos }, on: { click: () => this.setPref('position', pos) },
      }, h('span'))));

    const pct = (v) => `${Math.round(v)}%`;
    const off = (v) => `${v > 0 ? '+' : ''}${Math.round(v)}%`;
    const fmtLabel = (v) => (v === 'profile' ? this.t('ui_profile_default') : v === '24h' ? '24-hour' : v === '12h' ? '12-hour' : v);
    const tzLabel = (v) => this.t(`ui_tz_${v}`);

    return h('div.st-split', h('div.st-split__main',
      h('div.dc-card',
        this.field(this.t('ui_overlay_visible'), null, this.toggle(this.stored('overlayVisible'), this.locked('overlayVisible'), (v) => this.setPref('overlayVisible', v), this.t('ui_overlay_visible')), this.locked('overlayVisible')),
        this.field(this.t('ui_profile'), null, cards, this.locked('profile'), true),
        this.field(this.t('ui_position'), null, positions, this.locked('position')),
        this.field(this.t('ui_scale'), null, this.range(P.scale.min, P.scale.max, 5, this.stored('scale'), this.locked('scale'), (v, done) => { this.pending.scale = v; this.renderPreview(); if (done) this.setPref('scale', v); }, pct, this.t('ui_scale')), this.locked('scale')),
        isBar ? null : this.field(this.t('ui_offset_x'), null, this.range(P.offsetX.min, P.offsetX.max, 1, this.stored('offsetX'), this.locked('offsetX'), (v, done) => { this.pending.offsetX = v; this.renderPreview(); if (done) this.setPref('offsetX', v); }, off, this.t('ui_offset_x')), this.locked('offsetX')),
        this.field(this.t('ui_offset_y'), null, this.range(P.offsetY.min, P.offsetY.max, 1, this.stored('offsetY'), this.locked('offsetY'), (v, done) => { this.pending.offsetY = v; this.renderPreview(); if (done) this.setPref('offsetY', v); }, off, this.t('ui_offset_y')), this.locked('offsetY'))),
      h('div.dc-card',
        this.field(this.t('ui_date_format'), null, this.select(P.dateFormat.options.map((v) => ({ value: v, label: fmtLabel(v) })), this.stored('dateFormat'), this.locked('dateFormat'), (v) => this.setPref('dateFormat', v), this.t('ui_date_format')), this.locked('dateFormat')),
        this.field(this.t('ui_time_format'), null, this.seg(P.timeFormat.options.map((v) => ({ value: v, label: fmtLabel(v) })), this.stored('timeFormat'), this.locked('timeFormat'), (v) => this.setPref('timeFormat', v)), this.locked('timeFormat')),
        this.field(this.t('ui_timezone'), null, this.seg(P.timezone.options.map((v) => ({ value: v, label: tzLabel(v) })), this.stored('timezone'), this.locked('timezone'), (v) => this.setPref('timezone', v)), this.locked('timezone'))),
      h('div.dc-card',
        h('h3.dc-section-title', this.t('ui_lines')),
        FIELDS.map((f) => {
          const locked = !!(this.config.locks.show && this.config.locks.show[f]);
          return this.field(this.t(`ui_field_${f}`), null, this.toggle(this.storedShow(f), locked, (v) => this.setPref('show', { [f]: v }), this.t(`ui_field_${f}`)), locked);
        })),
    ), h('aside.st-split__side', preview));
  }

  renderPreview() {
    const c = this.previewCanvas;
    if (!c || !c.isConnected) return;
    const ctx = c.getContext('2d');
    const w = c.width; const hh = c.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // Neutral stand-in for the game view.
    ctx.fillStyle = '#1a2027';
    ctx.fillRect(0, 0, w, hh);
    ctx.fillStyle = '#222a32';
    ctx.fillRect(0, hh * 0.62, w, hh * 0.38);
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= w; x += 48) { ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, hh); ctx.stroke(); }
    for (let y = 0; y <= hh; y += 48) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(w, y + 0.5); ctx.stroke(); }
    const prefs = this.previewPrefs();
    const profile = this.config.profiles[prefs.profile];
    const st = this.state;
    const sample = st.recording && st.recording.state !== 'idle' ? st.recording
      : { state: 'recording', startedAt: this.app.now() - 83000, startTrigger: 'weapon_discharge', startLabel: 'Weapon discharge' };
    drawOverlay(ctx, {
      profile, prefs, identity: st.identity, recording: sample, incident: st.incident,
      branding: this.config.branding, strings: this.init.strings, serverTimeZone: this.init.serverTimeZone,
      logoImage: loadLogo(profile.logo),
    }, { width: w, height: hh, now: this.app.now(), blinkOn: Math.floor(Date.now() / 500) % 2 === 0 });
  }

  tabAudio() {
    const P = this.config.preferences;
    const prefs = this.previewPrefs();
    const sounds = (this.config.profiles[prefs.profile] || {}).sounds || {};
    const test = (file) => h('button.dc-btn.dc-btn--sm', { type: 'button', on: { click: () => play(file, this.stored('volume') / 100) } }, icon('play'), this.t('ui_test_sound'));
    const tog = (key, label, sound) => this.field(label, null, [sound ? test(sound) : null, this.toggle(this.stored(key), this.locked(key), (v) => this.setPref(key, v), label)], this.locked(key));
    return h('div.dc-card',
      this.field(this.t('ui_volume'), null, this.range(P.volume.min, P.volume.max, 5, this.stored('volume'), this.locked('volume'), (v, done) => { if (done) this.setPref('volume', v); }, (v) => `${Math.round(v)}%`, this.t('ui_volume')), this.locked('volume')),
      tog('powerSounds', this.t('ui_power_sounds'), sounds.powerOn),
      tog('recordSounds', this.t('ui_record_sounds'), sounds.recordStart),
      tog('ownBeep', this.t('ui_own_beep'), sounds.beep),
      tog('hearOtherCues', this.t('ui_other_cues'), null),
      tog('hearOtherBeeps', this.t('ui_other_beeps'), null));
  }

  tabRecording() {
    const flags = this.state.triggerFlags || {};
    const list = (this.init.triggers || []).filter((tr) => tr.id !== 'manual');
    const pendT = this.pending.triggers || {};
    const storedT = (this.state.storedPrefs && this.state.storedPrefs.triggers) || {};
    return [
      h('p.st-intro', this.t('ui_triggers_intro')),
      h('div.dc-card', list.length ? list.map((tr) => {
        const enabled = flags[tr.id] !== undefined ? flags[tr.id] : tr.enabled;
        const detail = tr.kind === 'pulse' ? this.t('ui_trigger_hold', { seconds: tr.holdSeconds }) : (tr.stopDelaySeconds ? this.t('ui_trigger_tail', { seconds: tr.stopDelaySeconds }) : '');
        let control;
        if (tr.playerCanDisable && tr.enabled) {
          const on = pendT[tr.id] !== undefined ? pendT[tr.id] : storedT[tr.id] !== false;
          control = this.toggle(on, !this.perms.settings, (v) => this.setPref('triggers', { [tr.id]: v }), tr.label);
        } else {
          control = h(`span.dc-badge${enabled ? '.dc-badge--ok' : ''}`, enabled ? this.t('ui_trigger_enabled') : this.t('ui_trigger_disabled'));
        }
        return this.field(tr.label, detail, control, false);
      }) : h('div.dc-empty', icon('trigger'), this.t('ui_trigger_disabled'))),
      h('div.st-note', { dataset: { kind: 'info' } }, icon('info'), this.config.recording.allowManualStop ? this.t('ui_manual_stop_allowed') : this.t('ui_manual_stop_blocked')),
    ];
  }

  tabOfficer() {
    const id = this.state.identity || {};
    const profile = this.state.profile || {};
    const editable = this.config.identity.allowSelfEdit && this.perms.profileEdit;
    const dept = this.currentDepartment();
    const errorEl = h('p.st-error', { role: 'alert' });
    const input = (key, max, placeholder) => h('input.dc-input', { type: 'text', maxLength: max, value: profile[key] || '', placeholder: placeholder || '', disabled: !editable, spellcheck: 'false', dataset: { key } });
    const name = input('name', this.config.identity.maxNameLength, this.init.playerName || '');
    const callsign = input('callsign', this.config.identity.maxCallsignLength, dept ? dept.callsignExample : '');
    const badge = input('badge', this.config.identity.maxBadgeLength, '');
    const save = h('button.dc-btn.dc-btn--primary', { type: 'button', disabled: !editable, on: { click: async () => {
      save.disabled = true;
      const r = await request('profile', { profile: { name: name.value, callsign: callsign.value, badge: badge.value } });
      save.disabled = false;
      errorEl.textContent = r.ok ? '' : (r.message || '');
      callsign.setAttribute('aria-invalid', String(!r.ok && r.reason === 'invalid_callsign'));
      this.setStatus(r.ok ? this.t('profile_saved') : (r.message || ''), r.ok ? 'ok' : 'warn');
    } } }, icon('check'), this.t('ui_save_profile'));
    const src = (s) => (s && s !== 'profile' ? this.t('ui_from_integration', { source: this.t(`ui_source_${s}`) }) : null);
    return [
      !editable ? h('div.st-note', { dataset: { kind: 'info' } }, icon('lock'), this.t('profile_locked')) : null,
      h('div.dc-card',
        this.field(this.t('ui_officer_name'), src(id.sources && id.sources.name), name, !editable, true),
        this.field(this.t('ui_callsign'), src(id.sources && id.sources.callsign) || (dept ? this.t('ui_callsign_example', { example: dept.callsignExample }) : null), callsign, !editable, true),
        this.field(this.t('ui_badge'), null, badge, !editable, true),
        errorEl,
        h('div.st-actions', save)),
      h('div.dc-card.st-summary',
        h('dl',
          h('dt', this.t('ui_unit_id')), h('dd.dc-mono', id.unitId || '—'),
          h('dt', this.t('ui_camera_id')), h('dd.dc-mono', id.cameraId || '—'),
          h('dt', this.t('ui_field_department')), h('dd', id.department ? `${id.department.name} (${id.department.abbreviation})` : '—'),
          h('dt', this.t('ui_callsign')), h('dd.dc-mono', id.callsign || '—'))),
    ];
  }

  tabDuty() {
    const st = this.state;
    const duty = st.duty;
    const depts = (this.config.departments || []).filter((d) => (this.init.allowedDepartments || []).includes(d.id));
    const current = duty.onDuty ? (this.config.departments || []).find((d) => d.id === duty.departmentId) : null;
    const errorEl = h('p.st-error', { role: 'alert' });
    const act = async (action, department) => {
      const r = await request('duty', { action, department });
      errorEl.textContent = r.ok || r.reason === 'choose_department' ? '' : (r.message || r.reason || '');
    };
    const status = h('div.st-statecard', { dataset: { kind: duty.onDuty ? 'ok' : 'off' } },
      h('div.st-statecard__icon', icon('duty')),
      h('div.st-statecard__main',
        h('div.st-statecard__title', duty.onDuty ? this.t('ui_duty_status_on', { department: current ? current.name : '—' }) : this.t('ui_duty_status_off')),
        duty.onDuty && duty.source ? h('div.st-statecard__meta', h('span.dc-badge', this.t('ui_duty_via', { source: this.t(`ui_source_${duty.source}`) }))) : null),
      duty.ownSource ? h('button.dc-btn', { type: 'button', disabled: !this.perms.duty, on: { click: () => act('off') } }, this.t('ui_go_off_duty')) : null);
    return [
      status,
      depts.length ? h('div.st-depts', depts.map((d) => {
        const isCurrent = current && current.id === d.id;
        return h('div.st-dept', { style: { '--dept': d.color } },
          h('span.st-dept__swatch'),
          h('div.st-dept__text', h('span.st-dept__name', d.name), h('span.st-dept__abbr.dc-mono', d.abbreviation)),
          isCurrent ? h('span.dc-badge.dc-badge--ok', icon('check'), this.t('ui_on'))
            : h('button.dc-btn.dc-btn--sm', { type: 'button', disabled: !this.perms.duty, on: { click: () => act('on', d.id) } }, duty.onDuty ? this.t('ui_switch_department') : this.t('ui_go_on_duty')));
      })) : h('div.dc-empty', icon('duty'), this.t('ui_no_departments')),
      errorEl,
    ];
  }

  tabAbout() {
    const integ = this.init.integrations || {};
    const row = (label, ok) => h('div.st-keyrow', h('span', label), h(`span.dc-badge${ok ? '.dc-badge--ok' : ''}`, ok ? this.t('ui_running') : this.t('ui_not_running')));
    return [
      h('div.st-about',
        brandLogo('dutycam-primary-white', `DutyCam. ${this.t('ui_about_tagline')}`, 'st-about__logo'),
        h('div.st-about__meta',
          h('div.dc-faint', `${this.t('ui_about_by')} · ${this.t('ui_version')} ${this.init.version || '1.1.0'}`),
          this.config.branding && this.config.branding.communityName ? h('div.dc-muted', this.config.branding.communityName) : null)),
      h('div.dc-card',
        h('h3.dc-section-title', this.t('ui_integrations')),
        row('Evidence', !!this.state.evidence),
        row('ERS', !!integ.ers),
        row('Night Shifts MDT', !!integ.nightshifts)),
      this.keybindsCard(),
    ];
  }
}
