'use strict';
/**
 * DutyCamCore — the server-authoritative body camera service. Owns camera,
 * duty and recording state for every player; everything else (net events,
 * exports, commands, integrations) calls into this object. FiveM natives are
 * injected through `fivem`/`net` adapters so the service is unit-testable.
 */

const { SessionManager, STATE, sanitizeContext } = require('./sessions');
const { TriggerRegistry } = require('./triggers');
const { PlayerRegistry } = require('./players');
const { createPermissions, NODES } = require('./permissions');
const prefsLib = require('./preferences');
const { validateProfile, resolveIdentity } = require('./identity');
const { resolveDuty } = require('./duty');
const { createWeaponFilter } = require('./weapons');
const { formatTemplate, deepFreeze } = require('../lib/util');

const SERVER_TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } })();
const SILENT_STOPS = new Set(['max_duration', 'player_dropped', 'resource_stop']);
// How many recent sound cues ride along in the state bag. Two can land in the
// same moment (record stop + power off), so a short log, not just the last.
const CUE_LOG = 4;

class DutyCamCore {
  /**
   * @param {object} o
   * @param {object} o.config        normalised config (loadConfig)
   * @param {object} o.locales       Locales table from Lua
   * @param {object} o.fivem         { getPlayerIdentifiers, getPlayerName, isAceAllowed, setPlayerState, getPlayers }
   * @param {object} o.net           { send(src, event, payload) }
   * @param {(name:string, payload:object) => void} o.emitPublic
   * @param {object} o.kv            KvStore
   * @param {object} o.log
   * @param {object} [o.clock]
   * @param {object} [o.scheduler]
   */
  constructor(o) {
    this.config = o.config;
    this.fivem = o.fivem;
    this.net = o.net;
    this.emitPublic = o.emitPublic || (() => {});
    this.kv = o.kv;
    this.log = o.log;
    this.clock = o.clock || { now: () => Date.now() };
    this.strings = Object.assign({}, (o.locales && o.locales.en) || {}, (o.locales && o.locales[o.config.Locale]) || {});
    this.evidenceAvailable = () => false;

    this.departments = new Map(o.config.Departments.map((d) => [d.id, d]));
    this.players = new PlayerRegistry({ fivem: o.fivem, kv: o.kv, log: o.log });
    this.perms = createPermissions({
      isAceAllowed: (src, node) => o.fivem.isAceAllowed(src, node),
      extraGrants: (src) => { const p = this.players.get(src); return p ? p.grants : null; },
    });
    this.triggers = new TriggerRegistry({
      config: o.config,
      getDepartment: (pid) => { const p = this.players.get(pid); return p ? this.currentDepartment(p) : null; },
      getStoredPrefs: (pid) => { const p = this.players.get(pid); return p ? p.stored.prefs : null; },
    });
    this.sessions = new SessionManager({
      clock: this.clock,
      scheduler: o.scheduler,
      getTrigger: (pid, id) => this.triggers.get(pid, id),
      getPolicy: (pid) => this.policyFor(pid),
      canStart: (pid, triggerId) => this.canStart(pid, triggerId),
      onEvent: (type, payload) => this.onSessionEvent(type, payload),
    });
    this.weapons = createWeaponFilter(o.config.Triggers.weapon_discharge);
    this.pendingRestore = new Map();
    this.clientConfig = deepFreeze(this.buildClientConfig());
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  t(key, vars) {
    const template = this.strings[key];
    return template === undefined ? key : formatTemplate(template, vars || {});
  }

  notify(src, key, vars, type) {
    this.net.send(src, 'dutycam:core:notify', { v: 1, key, text: this.t(key, vars), type: type || 'info' });
  }

  department(id) { return (id && this.departments.get(id)) || null; }

  /** Department used for identity/policy: on-duty department, else last used. */
  currentDepartment(p) {
    if (p.duty.onDuty && p.duty.departmentId) return this.department(p.duty.departmentId);
    const last = this.department(p.stored.lastDepartment);
    if (last && this.perms.has(p.src, last.permission)) return last;
    return this.department(this.config.Duty.defaultDepartment);
  }

  allowedDepartments(p) {
    return this.config.Departments.filter((d) => this.perms.has(p.src, d.permission));
  }

  identity(p) { return resolveIdentity(this.config, p, this.currentDepartment(p)); }

  preferences(p) { return prefsLib.effective(this.config, p.stored.prefs, this.currentDepartment(p)); }

  policyFor(pid) {
    const R = this.config.Recording;
    const p = this.players.get(pid);
    const d = p ? this.currentDepartment(p) : null;
    const r = (d && d.recording) || {};
    return {
      minDurationSeconds: r.minDurationSeconds != null ? r.minDurationSeconds : R.minDurationSeconds,
      maxDurationSeconds: r.maxDurationSeconds != null ? r.maxDurationSeconds : R.maxDurationSeconds,
      allowManualStop: r.allowManualStop != null ? r.allowManualStop : R.allowManualStop,
      manualStopSuppresses: R.manualStopSuppressesActiveTriggers,
    };
  }

  triggerLabel(pid, id) {
    if (id === 'continuation') return this.t('reason_manual');
    const def = this.triggers.get(pid, id);
    return def ? def.label : id;
  }

  // ── Client payloads ──────────────────────────────────────────────────────

  buildClientConfig() {
    const c = this.config;
    const w = c.Triggers.weapon_discharge;
    return {
      debug: c.Debug,
      branding: c.Branding,
      commands: c.Commands,
      keybinds: c.Keybinds,
      camera: { requireDuty: c.Camera.requireDuty, bootTimeMs: c.Camera.bootTimeMs },
      overlay: c.Overlay,
      beep: c.Beep,
      nearbySounds: c.NearbySounds,
      notifications: c.Notifications,
      identity: { allowSelfEdit: c.Identity.allowSelfEdit, maxNameLength: c.Identity.maxNameLength, maxCallsignLength: c.Identity.maxCallsignLength, maxBadgeLength: c.Identity.maxBadgeLength },
      profiles: c.Profiles,
      preferences: c.Preferences,
      locks: prefsLib.locks(c),
      serviceTypes: c.ServiceTypes,
      departments: c.Departments.map((d) => ({ id: d.id, name: d.name, abbreviation: d.abbreviation, color: d.color, serviceType: d.serviceType, profiles: d.profiles, defaultProfile: d.defaultProfile, callsignExample: d.callsign.example })),
      recording: { allowManualStop: c.Recording.allowManualStop },
      weapon: { excludedWeapons: w.excludedWeapons, includeStunGun: w.includeStunGun },
      integrations: {
        ers: { enabled: c.Integrations.ers.enabled, resource: c.Integrations.ers.resource, pollOnShiftMs: c.Integrations.ers.pollOnShiftMs, pollOffShiftMs: c.Integrations.ers.pollOffShiftMs },
        nightshifts: { enabled: c.Integrations.nightshifts.enabled, resource: c.Integrations.nightshifts.resource },
      },
    };
  }

  recordingView(pid) {
    const s = this.sessions.snapshot(pid);
    if (!s || s.state === STATE.IDLE) return { state: STATE.IDLE };
    return {
      state: s.state,
      sessionId: s.sessionId,
      startedAt: s.startedAt,
      segment: s.segment,
      startTrigger: s.startTrigger,
      startLabel: this.triggerLabel(pid, s.startTrigger),
      activeTriggers: s.activeTriggers,
      triggers: s.triggers.map((t) => ({ id: t.id, label: t.label })),
      stopAt: s.stopAt || null,
    };
  }

  clientState(p, cue) {
    const dept = this.currentDepartment(p);
    return {
      v: 1,
      serverTime: this.clock.now(),
      camera: { active: p.camera.active, since: p.camera.since },
      recording: this.recordingView(p.src),
      duty: { onDuty: p.duty.onDuty, departmentId: p.duty.departmentId, source: p.duty.source, since: p.duty.since, ownSource: !!p.duty.sources.dutycam },
      department: dept ? dept.id : null,
      identity: this.identity(p),
      profile: p.stored.profile || {},
      prefs: this.preferences(p),
      storedPrefs: p.stored.prefs || {},
      triggerFlags: this.triggers.clientFlags(p.src),
      incident: p.incident,
      evidence: this.evidenceAvailable(),
      cue: cue || null,
    };
  }

  pushState(src, cue) {
    const p = this.players.get(src);
    if (!p) return;
    if (cue) this.noteCue(p, cue);
    if (p.ready) this.net.send(src, 'dutycam:core:state', this.clientState(p, cue));
    this.updateStateBag(p);
  }

  /**
   * Logs a sound cue for the state bag, so players near this officer hear
   * the camera too. Numbered, so a client plays each cue once; timed, so a
   * client that only sees the bag later doesn't play old news.
   */
  noteCue(p, cue) {
    if (!this.config.NearbySounds.enabled) return;
    p.cueSeq = (p.cueSeq || 0) + 1;
    p.cues = (p.cues || []).concat([{ n: p.cueSeq, cue, at: this.clock.now() }]).slice(-CUE_LOG);
  }

  updateStateBag(p) {
    const rec = this.sessions.snapshot(p.src);
    const recording = !!rec && rec.state !== STATE.IDLE;
    const value = {
      v: 1,
      camera: p.camera.active,
      recording,
      recStart: recording ? rec.startedAt : 0,
      profile: this.preferences(p).profile,
      cues: p.cues || [],
    };
    const key = JSON.stringify(value);
    if (p.lastBag === key) return;
    p.lastBag = key;
    try { this.fivem.setPlayerState(p.src, 'dutycam', value, true); } catch (e) { /* player gone */ }
  }

  initPayload(p) {
    return {
      v: 1,
      apiVersion: 1,
      serverTimeZone: SERVER_TZ,
      config: this.clientConfig,
      strings: this.strings,
      perms: this.perms.summary(p.src),
      allowedDepartments: this.allowedDepartments(p).map((d) => d.id),
      triggers: this.triggers.list(p.src),
      listeners: this.triggers.clientListeners(),
      state: this.clientState(p, null),
    };
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  /** Client finished loading and asks for its configuration. */
  hello(src) {
    const p = this.players.ensure(src);
    const first = !p.ready;
    p.ready = true;
    this.net.send(src, 'dutycam:core:init', this.initPayload(p));
    this.updateStateBag(p);
    if (first) this.applyRestore(p);
    this.sessions.reevaluate(src);
    return p;
  }

  playerDropped(src) {
    const p = this.players.get(src);
    if (!p) return;
    this.sessions.remove(src);
    if (p.camera.active) this.emitPublic('dutycam:v1:camera:changed', { v: 1, playerId: p.src, active: false, reason: 'player_dropped' });
    if (p.duty.onDuty) this.emitPublic('dutycam:v1:duty:changed', { v: 1, playerId: p.src, onDuty: false, departmentId: null, source: null, reason: 'player_dropped' });
    this.players.remove(src);
  }

  /** Re-sends init to one player (their permissions changed). */
  refreshPlayer(src) {
    const p = this.players.get(src);
    if (p && p.ready) this.net.send(p.src, 'dutycam:core:init', this.initPayload(p));
  }

  /** Re-sends init to everyone (permissions changed, integration reloaded…). */
  refreshAll() {
    for (const p of this.players.all()) if (p.ready) this.net.send(p.src, 'dutycam:core:init', this.initPayload(p));
  }

  // ── Camera ───────────────────────────────────────────────────────────────

  canActivateCamera(p) {
    if (!this.perms.has(p.src, NODES.use)) return { ok: false, reason: 'no_permission' };
    if (this.config.Camera.requireDuty && !p.duty.onDuty) return { ok: false, reason: 'not_on_duty' };
    return { ok: true };
  }

  /**
   * @param {object} [opts] { force, reevaluate=true, by }
   */
  setCamera(src, on, reason, opts) {
    const o = Object.assign({ force: false, reevaluate: true }, opts || {});
    const p = this.players.get(src);
    if (!p) return { ok: false, reason: 'unknown_player' };
    if (p.camera.active === !!on) return { ok: true, action: 'noop' };
    if (on && !o.force) {
      const gate = this.canActivateCamera(p);
      if (!gate.ok) return gate;
    }
    p.camera = { active: !!on, since: this.clock.now(), reason: reason || null };
    this.emitPublic('dutycam:v1:camera:changed', { v: 1, playerId: p.src, active: !!on, reason: reason || null });
    if (!on && this.config.Recording.stopOnCameraOff && this.sessions.isRecording(src)) {
      this.sessions.forceStop(src, 'camera_off');
    }
    this.pushState(src, on ? 'powerOn' : 'powerOff');
    if (on && o.reevaluate) this.sessions.reevaluate(src);
    this.saveRuntimeSoon();
    return { ok: true, action: on ? 'on' : 'off' };
  }

  /** Player pressed the camera key / command. */
  toggleCamera(src) {
    const p = this.players.get(src);
    if (!p) return;
    if (p.camera.active) {
      this.setCamera(src, false, 'manual');
      return;
    }
    const r = this.setCamera(src, true, 'manual');
    if (!r.ok) {
      this.notify(src, r.reason === 'not_on_duty' ? 'camera_requires_duty' : 'camera_on_denied', null, 'error');
      return;
    }
    if (this.config.Keybinds.toggleStartsRecording && this.perms.has(src, NODES.recordStart)) {
      this.sessions.manualStart(src, { by: 'camera_toggle' });
    }
  }

  // ── Recording ────────────────────────────────────────────────────────────

  canStart(pid, triggerId) {
    const p = this.players.get(pid);
    if (!p) return { ok: false, reason: 'unknown_player' };
    if (!p.ready) return { ok: false, reason: 'client_not_ready' };
    if (!this.perms.has(pid, NODES.use)) return { ok: false, reason: 'no_permission' };
    if (this.config.Camera.requireDuty && !p.duty.onDuty) return { ok: false, reason: 'not_on_duty' };
    if (this.config.Recording.requireCameraOn && !p.camera.active) {
      const def = this.triggers.get(pid, triggerId);
      if (!def || !def.autoActivateCamera) return { ok: false, reason: 'camera_off' };
      const r = this.setCamera(pid, true, `auto:${triggerId}`, { reevaluate: false });
      if (!r.ok) return r;
    }
    return { ok: true };
  }

  /** Player pressed the record key / command. action: toggle | start | stop */
  recordCommand(src, action) {
    const p = this.players.get(src);
    if (!p) return { ok: false, reason: 'unknown_player' };
    let act = action;
    if (act === 'toggle') act = this.sessions.getState(src) === STATE.RECORDING ? 'stop' : 'start';
    if (act === 'start') {
      if (!this.perms.has(src, NODES.recordStart)) { this.notify(src, 'recording_start_denied', null, 'error'); return { ok: false, reason: 'no_permission' }; }
      const r = this.sessions.manualStart(src, { by: 'player' });
      return r;
    }
    if (act === 'stop') {
      if (!this.perms.has(src, NODES.recordStop)) { this.notify(src, 'recording_stop_not_allowed', null, 'error'); return { ok: false, reason: 'no_permission' }; }
      const override = this.perms.has(src, NODES.recordOverride);
      const r = this.sessions.manualStop(src, { by: 'player' }, { override });
      if (!r.ok && r.reason === 'auto_trigger_active') {
        this.notify(src, 'recording_stop_denied', { reason: this.triggerLabel(src, r.trigger) }, 'warning');
      }
      return r;
    }
    return { ok: false, reason: 'bad_action' };
  }

  /** Fires a trigger for a player. action: pulse | start | stop */
  fireTrigger(src, triggerId, action, context) {
    if (!this.players.has(src)) return { ok: false, reason: 'unknown_player' };
    const ctx = sanitizeContext(context);
    if (action === 'pulse') return this.sessions.pulse(src, triggerId, ctx);
    if (action === 'start') return this.sessions.activate(src, triggerId, ctx);
    if (action === 'stop') return this.sessions.deactivate(src, triggerId, ctx);
    return { ok: false, reason: 'bad_action' };
  }

  weaponAllowed(weapon) { return this.weapons.clientAllowed(weapon); }

  /** OneSync weaponDamageEvent from `src` (server-side shot detection). */
  weaponDamage(src, weaponHash) {
    const def = this.triggers.get(src, 'weapon_discharge');
    if (!def || !def.enabled || !def.detectOnServer) return null;
    if (!this.weapons.serverAllowed(weaponHash)) return null;
    return this.fireTrigger(src, 'weapon_discharge', 'pulse', { weapon: weaponHash >>> 0, detectedBy: 'server' });
  }

  /** Trigger reported by the player's own client — allow-listed only. */
  clientTrigger(src, triggerId, action, context) {
    const def = this.triggers.base(triggerId);
    if (!def || !def.clientReportable) return { ok: false, reason: 'not_client_reportable' };
    if (def.kind === 'pulse' && action !== 'pulse') return { ok: false, reason: 'bad_action' };
    if (def.kind === 'level' && action !== 'start' && action !== 'stop') return { ok: false, reason: 'bad_action' };
    return this.fireTrigger(src, triggerId, action, context);
  }

  onSessionEvent(type, snap) {
    const pid = snap.playerId;
    const p = this.players.get(pid);
    const publicPayload = () => ({ v: 1, playerId: pid, session: snap, context: p ? this.context(pid) : null });
    switch (type) {
      case 'started': {
        this.emitPublic('dutycam:v1:session:started', publicPayload());
        const continuation = snap.startTrigger === 'continuation';
        this.pushState(pid, continuation ? null : 'recordStart');
        if (!continuation) {
          this.notify(pid, 'recording_started', { reason: this.triggerLabel(pid, snap.startTrigger) }, 'recording');
          if (!this.evidenceAvailable()) this.notify(pid, 'recording_indicator_only', null, 'warning');
        }
        this.saveRuntimeSoon();
        this.log.debug(`Session ${snap.sessionId} started for ${pid} (${snap.startTrigger})`);
        break;
      }
      case 'updated':
        this.emitPublic('dutycam:v1:session:updated', publicPayload());
        this.pushState(pid);
        break;
      case 'stopping':
        this.emitPublic('dutycam:v1:session:stopping', Object.assign(publicPayload(), { stopAt: snap.stopAt }));
        this.pushState(pid);
        break;
      case 'resumed':
        this.emitPublic('dutycam:v1:session:updated', publicPayload());
        this.pushState(pid);
        break;
      case 'stopped': {
        this.emitPublic('dutycam:v1:session:stopped', publicPayload());
        const silent = SILENT_STOPS.has(snap.stopReason);
        if (p) {
          this.pushState(pid, silent ? null : 'recordStop');
          if (!silent) this.notify(pid, 'recording_stopped', null, 'info');
        }
        this.saveRuntimeSoon();
        this.log.debug(`Session ${snap.sessionId} stopped for ${pid} (${snap.stopReason}, ${Math.round(snap.durationMs / 1000)}s)`);
        break;
      }
      case 'rejected': {
        if (snap.triggerId === 'manual' && p) {
          const key = { camera_off: 'recording_camera_off', not_on_duty: 'recording_not_on_duty', no_permission: 'recording_no_permission' }[snap.reason];
          if (key) this.notify(pid, key, null, 'error');
        }
        this.log.debug(`Trigger ${snap.triggerId} for ${pid} rejected: ${snap.reason}`);
        break;
      }
      case 'deferred':
        this.log.debug(`Trigger ${snap.triggerId} for ${pid} deferred ${snap.retryInMs}ms (cooldown)`);
        break;
      default:
        break;
    }
  }

  // ── Duty ─────────────────────────────────────────────────────────────────

  /**
   * Sets one duty source for a player. value: null (off) or { departmentId, detail }.
   */
  setDutySource(src, source, value) {
    const p = this.players.get(src);
    if (!p) return { ok: false, reason: 'unknown_player' };
    if (!this.config.Duty.sources[source]) return { ok: false, reason: 'source_disabled' };
    let v = value || null;
    if (v && v.departmentId && !this.department(v.departmentId)) v = Object.assign({}, v, { departmentId: null });
    if (v && source !== 'dutycam' && this.config.Duty.requirePermissionForIntegrations) {
      const d = this.department(v.departmentId);
      if (!d || !this.perms.has(src, d.permission)) {
        this.log.debug(`${source} reported duty for ${src} without department permission; ignored`);
        v = null;
      }
    }
    const prev = p.duty.sources[source];
    if (!prev && !v) return { ok: true, action: 'noop' };
    if (prev && v && prev.departmentId === v.departmentId) { prev.detail = v.detail || prev.detail; return { ok: true, action: 'noop' }; }
    p.duty.sources[source] = v ? { departmentId: v.departmentId || null, at: this.clock.now(), detail: v.detail || null } : null;
    this.recomputeDuty(p, source);
    return { ok: true, action: 'updated' };
  }

  recomputeDuty(p, cause) {
    const r = resolveDuty(this.config, p.duty.sources);
    const changed = r.onDuty !== p.duty.onDuty || r.departmentId !== p.duty.departmentId;
    p.duty.source = r.source;
    if (!changed) return;
    const wasOn = p.duty.onDuty;
    p.duty.onDuty = r.onDuty;
    p.duty.departmentId = r.departmentId;
    p.duty.since = this.clock.now();
    if (r.departmentId && p.stored.lastDepartment !== r.departmentId) {
      p.stored.lastDepartment = r.departmentId;
      this.players.save(p);
    }
    const dept = this.department(r.departmentId);
    this.emitPublic('dutycam:v1:duty:changed', { v: 1, playerId: p.src, onDuty: r.onDuty, departmentId: r.departmentId, source: r.source, reason: cause });
    if (this.config.Duty.announce && p.ready) {
      if (r.onDuty) this.notify(p.src, 'duty_on', { department: dept ? dept.name : '—' }, 'success');
      else this.notify(p.src, 'duty_off', null, 'info');
    }
    if (!r.onDuty) {
      if (this.config.Recording.stopOnOffDuty && this.sessions.isRecording(p.src)) this.sessions.forceStop(p.src, 'off_duty');
      if (this.config.Camera.autoOffWhenOffDuty && p.camera.active) this.setCamera(p.src, false, 'off_duty', { force: true });
    } else {
      if (!wasOn && this.config.Camera.autoOnWhenOnDuty && !p.camera.active) this.setCamera(p.src, true, 'on_duty', { reevaluate: false });
      const t = this.triggers.get(p.src, 'duty_change');
      if (t && t.enabled) this.sessions.pulse(p.src, 'duty_change', { duty: 'on', department: r.departmentId });
    }
    this.pushState(p.src);
    if (r.onDuty) this.sessions.reevaluate(p.src);
    this.saveRuntimeSoon();
  }

  /** /dutycamduty or the Duty tab. action: toggle | on | off */
  dutyCommand(src, action, departmentId) {
    const p = this.players.get(src);
    if (!p) return { ok: false, reason: 'unknown_player' };
    if (!this.perms.has(src, NODES.duty)) { this.notify(src, 'duty_denied', { department: departmentId || 'DutyCam' }, 'error'); return { ok: false, reason: 'no_permission' }; }
    const own = p.duty.sources.dutycam;
    let on = action === 'on' || (action === 'toggle' && !own);
    if (action === 'toggle' && own && departmentId && departmentId !== own.departmentId) on = true; // switch department
    if (!on) {
      this.setDutySource(src, 'dutycam', null);
      if (p.duty.onDuty) this.notify(src, 'duty_still_on', { source: p.duty.source }, 'info');
      return { ok: true, action: 'off' };
    }
    const allowed = this.allowedDepartments(p);
    let dept = null;
    if (departmentId) {
      dept = this.department(departmentId);
      if (!dept) { this.notify(src, 'duty_unknown_department', { department: departmentId }, 'error'); return { ok: false, reason: 'unknown_department' }; }
      if (!allowed.includes(dept)) { this.notify(src, 'duty_denied', { department: dept.name }, 'error'); return { ok: false, reason: 'no_permission' }; }
    } else if (allowed.length === 1) {
      dept = allowed[0];
    } else if (allowed.length === 0) {
      this.notify(src, 'duty_no_department', null, 'error');
      return { ok: false, reason: 'no_department' };
    } else {
      const last = allowed.find((d) => d.id === p.stored.lastDepartment);
      if (last) dept = last;
      else {
        this.net.send(src, 'dutycam:core:chooseDepartment', { v: 1, departments: allowed.map((d) => d.id) });
        this.notify(src, 'duty_choose', null, 'info');
        return { ok: false, reason: 'choose_department' };
      }
    }
    this.setDutySource(src, 'dutycam', { departmentId: dept.id });
    return { ok: true, action: 'on', departmentId: dept.id };
  }

  // ── Preferences & officer profile ────────────────────────────────────────

  savePrefs(src, update) {
    const p = this.players.get(src);
    if (!p) return { ok: false, reason: 'unknown_player' };
    if (!this.perms.has(src, NODES.settings)) return { ok: false, reason: 'no_permission', message: this.t('settings_denied') };
    const { changes, rejected } = prefsLib.validateUpdate(this.config, this.triggers, src, update);
    if (Object.keys(changes).length) {
      p.stored.prefs = prefsLib.applyChanges(p.stored.prefs, changes);
      this.players.save(p);
      this.pushState(src);
    }
    return { ok: true, rejected, message: rejected.length ? this.t('settings_rejected') : this.t('settings_saved') };
  }

  resetPrefs(src) {
    const p = this.players.get(src);
    if (!p) return { ok: false, reason: 'unknown_player' };
    if (!this.perms.has(src, NODES.settings)) return { ok: false, reason: 'no_permission', message: this.t('settings_denied') };
    p.stored.prefs = {};
    this.players.save(p);
    this.pushState(src);
    return { ok: true, message: this.t('settings_saved') };
  }

  saveProfile(src, input) {
    const p = this.players.get(src);
    if (!p) return { ok: false, reason: 'unknown_player' };
    if (!this.config.Identity.allowSelfEdit || !this.perms.has(src, NODES.profileEdit)) {
      return { ok: false, reason: 'locked', message: this.t('profile_locked') };
    }
    const r = validateProfile(this.config, this.currentDepartment(p), input);
    if (!r.ok) return { ok: false, reason: r.error, message: this.t('profile_invalid_callsign', { example: r.example || '' }) };
    // Merge so fields written by a newer DutyCam version survive an edit here.
    p.stored.profile = Object.assign({}, p.stored.profile, r.profile);
    this.players.save(p);
    this.pushState(src);
    return { ok: true, message: this.t('profile_saved') };
  }

  // ── Context for other resources ──────────────────────────────────────────

  context(src) {
    const p = this.players.get(src);
    if (!p) return null;
    const ids = Object.assign({}, p.identifiers);
    const rec = this.sessions.snapshot(src);
    const ers = p.integrations.ers || {};
    const ns = p.integrations.nightshifts || {};
    return {
      v: 1,
      playerId: p.src,
      playerName: p.fivemName,
      license: p.license,
      identifiers: ids,
      identity: this.identity(p),
      duty: { onDuty: p.duty.onDuty, departmentId: p.duty.departmentId, source: p.duty.source, since: p.duty.since },
      camera: { active: p.camera.active, since: p.camera.since },
      recording: rec && rec.state !== STATE.IDLE ? rec : null,
      profile: this.preferences(p).profile,
      incident: p.incident,
      integrations: {
        ers: { onShift: !!ers.onShift, serviceType: ers.serviceType || null, callout: ers.callout || null },
        nightshifts: { onShift: !!ns.onShift, callsign: ns.callsign || null, department: ns.departmentShortName || null, activeCallId: ns.activeCallId || null },
      },
    };
  }

  setIncident(src, incident) {
    const p = this.players.get(src);
    if (!p) return false;
    if (!incident) p.incident = null;
    else {
      const id = String(incident.id || '').slice(0, 48);
      if (!id) return false;
      p.incident = { id, label: String(incident.label || '').slice(0, 96), source: String(incident.source || 'api').slice(0, 32), at: this.clock.now() };
    }
    this.emitPublic('dutycam:v1:incident:changed', { v: 1, playerId: p.src, incident: p.incident });
    this.pushState(src);
    return true;
  }

  // ── Restart safety ───────────────────────────────────────────────────────

  runtimeSnapshot() {
    const players = {};
    for (const p of this.players.all()) {
      const levels = this.sessions.activeTriggers(p.src) || [];
      players[p.license] = {
        src: p.src,
        camera: p.camera.active,
        dutycam: p.duty.sources.dutycam ? p.duty.sources.dutycam.departmentId : null,
        manual: levels.includes('manual'),
        sessionId: (this.sessions.snapshot(p.src) || {}).sessionId || null,
      };
    }
    return { v: 1, at: Date.now(), players };
  }

  saveRuntimeSoon() {
    if (this.runtimeTimer || !this.kv) return;
    this.runtimeTimer = setTimeout(() => { this.runtimeTimer = null; this.kv.setJson('runtime', this.runtimeSnapshot()); }, 1000);
    if (this.runtimeTimer.unref) this.runtimeTimer.unref();
  }

  saveRuntimeNow() {
    if (this.runtimeTimer) { clearTimeout(this.runtimeTimer); this.runtimeTimer = null; }
    if (this.kv) this.kv.setJson('runtime', this.runtimeSnapshot());
  }

  /** Loads the runtime snapshot written when the resource last stopped. */
  loadRestore(maxAgeMs) {
    const snap = this.kv ? this.kv.getJson('runtime', null) : null;
    if (!snap || !snap.players || Date.now() - snap.at > maxAgeMs) return 0;
    for (const [license, entry] of Object.entries(snap.players)) this.pendingRestore.set(license, entry);
    this.kv.delete('runtime');
    return this.pendingRestore.size;
  }

  applyRestore(p) {
    const entry = this.pendingRestore.get(p.license);
    if (!entry) return;
    this.pendingRestore.delete(p.license);
    if (entry.src !== p.src) return; // reconnected meanwhile: start clean
    if (entry.dutycam && this.department(entry.dutycam)) this.setDutySource(p.src, 'dutycam', { departmentId: entry.dutycam });
    if (entry.camera) this.setCamera(p.src, true, 'restored', { force: true, reevaluate: false });
    if (entry.manual) this.sessions.manualStart(p.src, { by: 'restore', restoredFrom: entry.sessionId });
    this.log.info(`Restored body camera state for ${this.log.id(p.license)} after restart`);
  }

  /** Resource stopping: close sessions cleanly so evidence can finalise. */
  shutdown() {
    this.saveRuntimeNow();
    for (const p of this.players.all()) {
      if (this.sessions.isRecording(p.src)) this.sessions.forceStop(p.src, 'resource_stop');
    }
  }
}

module.exports = { DutyCamCore, SILENT_STOPS, CUE_LOG };
