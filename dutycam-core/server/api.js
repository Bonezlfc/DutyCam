'use strict';
/**
 * Public server exports (API version 1). Documented in docs/API.md.
 * Every export validates its arguments and never throws into the caller;
 * failures return false / null / { ok = false, reason }.
 */

/* global GetInvokingResource */
// Note: inside a CommonJS module `exports` is module.exports — FiveM's export
// registration function lives on the global object.

const { STATE } = require('./core/sessions');
const { sanitizeText, deepClone } = require('./lib/util');

const API_VERSION = 1;

function registerExports(core, log, state) {
  const playerOk = (src) => core.players.has(Number(src));
  const invoker = () => {
    try { return GetInvokingResource() || 'unknown'; } catch (e) { return 'unknown'; }
  };
  const safe = (name, fn, fallback) => {
    global.exports(name, (...args) => {
      try { return fn(...args); } catch (e) {
        log.error(`Export ${name} failed (called by ${invoker()}): ${e && e.stack ? e.stack : e}`);
        return fallback;
      }
    });
  };
  /** Resolves a trigger id: built-in/config ids, or "<resource>:<name>", or a short name owned by the caller. */
  const resolveTrigger = (id) => {
    if (typeof id !== 'string') return null;
    if (core.triggers.has(id)) return id;
    const ns = `${invoker()}:${id}`;
    return core.triggers.has(ns) ? ns : null;
  };
  const ctxOf = (ctx) => (ctx && typeof ctx === 'object' ? Object.assign({}, ctx, { by: invoker() }) : { by: invoker() });

  safe('GetApiVersion', () => API_VERSION, API_VERSION);

  // ── Camera ──
  safe('ActivateCamera', (src, reason) => playerOk(src) && core.setCamera(Number(src), true, `api:${sanitizeText(reason || invoker(), 48)}`).ok, false);
  safe('DeactivateCamera', (src, reason) => playerOk(src) && core.setCamera(Number(src), false, `api:${sanitizeText(reason || invoker(), 48)}`, { force: true }).ok, false);
  safe('IsCameraActive', (src) => { const p = core.players.get(Number(src)); return !!(p && p.camera.active); }, false);
  safe('GetCameraState', (src) => {
    const p = core.players.get(Number(src));
    return p ? { active: p.camera.active, since: p.camera.since, reason: p.camera.reason } : null;
  }, null);

  // ── Recording ──
  safe('StartRecording', (src, context) => {
    if (!playerOk(src)) return { ok: false, reason: 'unknown_player' };
    return core.sessions.manualStart(Number(src), ctxOf(context));
  }, { ok: false, reason: 'error' });
  safe('StopRecording', (src, reason) => {
    if (!playerOk(src)) return { ok: false, reason: 'unknown_player' };
    const r = core.sessions.manualStop(Number(src), { by: invoker(), reason: sanitizeText(reason || '', 64) }, { override: true });
    return { ok: r.ok, reason: r.reason || null, sessionId: r.session ? r.session.sessionId : null };
  }, { ok: false, reason: 'error' });
  safe('IsRecording', (src) => core.sessions.isRecording(Number(src)), false);
  safe('GetRecordingState', (src) => {
    const s = core.sessions.snapshot(Number(src));
    return s && s.state !== STATE.IDLE ? deepClone(s) : null;
  }, null);
  safe('GetActiveSessions', () => core.sessions.allSnapshots()
    .filter((s) => s.state !== STATE.IDLE)
    .map((s) => ({ session: deepClone(s), context: core.context(s.playerId) })), []);

  // ── Triggers ──
  safe('RegisterTrigger', (spec) => core.triggers.register(invoker(), spec), { ok: false, error: 'error' });
  safe('UnregisterTrigger', (id) => {
    const full = resolveTrigger(id);
    if (!full) return false;
    const def = core.triggers.base(full);
    if (!def || def.source !== 'api' || def.resource !== invoker()) return false;
    core.triggers.unregister(full);
    core.sessions.clearTrigger(full);
    return true;
  }, false);
  safe('ActivateTrigger', (src, id, context) => {
    const full = resolveTrigger(id);
    if (!full) return { ok: false, reason: 'unknown_trigger' };
    return core.fireTrigger(Number(src), full, 'start', ctxOf(context));
  }, { ok: false, reason: 'error' });
  safe('DeactivateTrigger', (src, id, context) => {
    const full = resolveTrigger(id);
    if (!full) return { ok: false, reason: 'unknown_trigger' };
    return core.fireTrigger(Number(src), full, 'stop', ctxOf(context));
  }, { ok: false, reason: 'error' });
  safe('PulseTrigger', (src, id, context) => {
    const full = resolveTrigger(id);
    if (!full) return { ok: false, reason: 'unknown_trigger' };
    return core.fireTrigger(Number(src), full, 'pulse', ctxOf(context));
  }, { ok: false, reason: 'error' });
  safe('GetTriggers', () => core.triggers.list(), []);

  // ── Duty & identity ──
  safe('SetDuty', (src, onDuty, departmentId) => {
    if (!playerOk(src)) return { ok: false, reason: 'unknown_player' };
    if (onDuty && departmentId && !core.department(departmentId)) return { ok: false, reason: 'unknown_department' };
    return core.setDutySource(Number(src), 'api', onDuty ? { departmentId: departmentId || null, detail: { by: invoker() } } : null);
  }, { ok: false, reason: 'error' });
  safe('IsOnDuty', (src) => { const p = core.players.get(Number(src)); return !!(p && p.duty.onDuty); }, false);
  safe('GetPlayerContext', (src) => core.context(Number(src)), null);
  /** ACE + dutycam.admin + integration grants (Night Shifts mapping) for any `dutycam.*` node. */
  safe('HasPermission', (src, node) => {
    const id = Number(src);
    if (typeof node !== 'string' || !/^dutycam(\.[a-z0-9_]{1,32}){0,4}$/.test(node) || !core.players.has(id)) return false;
    return core.perms.has(id, node);
  }, false);
  safe('GetDepartments', () => deepClone(core.config.Departments), []);
  safe('GetDepartment', (id) => { const d = core.department(id); return d ? deepClone(d) : null; }, null);
  safe('GetServiceTypes', () => deepClone(core.config.ServiceTypes), []);
  safe('GetProfiles', () => deepClone(core.config.Profiles), {});
  safe('SetIncident', (src, incident) => playerOk(src) && core.setIncident(Number(src), incident || null), false);

  // ── Misc ──
  safe('Notify', (src, text, type) => {
    if (!playerOk(src)) return false;
    const t = ['info', 'success', 'warning', 'error'].includes(type) ? type : 'info';
    core.net.send(Number(src), 'dutycam:core:notify', { v: 1, key: null, text: sanitizeText(text, 200), type: t });
    return true;
  }, false);
  safe('GetActiveCameras', () => core.players.all().filter((p) => p.camera.active).map((p) => {
    const id = core.identity(p);
    return { playerId: p.src, name: id.name, callsign: id.callsign, unitId: id.unitId, cameraId: id.cameraId,
      departmentId: id.department ? id.department.id : null, recording: core.sessions.isRecording(p.src) };
  }), []);
  safe('FindCameraByName', (query) => {
    const q = sanitizeText(query, 40).toLowerCase();
    if (!q) return [];
    return core.players.all().filter((p) => {
      const id = core.identity(p);
      return [id.name, id.callsign, id.unitId, id.cameraId, p.fivemName].some((v) => v && String(v).toLowerCase().includes(q));
    }).map((p) => ({ playerId: p.src, name: core.identity(p).name, unitId: core.identity(p).unitId, active: p.camera.active }));
  }, []);

  // ── Evidence provider registration (used by dutycam-evidence) ──
  safe('RegisterEvidenceProvider', (info) => {
    state.evidenceProvider = { resource: invoker(), version: info && info.version ? String(info.version).slice(0, 16) : null };
    log.info(`Evidence provider registered: ${state.evidenceProvider.resource}`);
    for (const p of core.players.all()) core.pushState(p.src);
    return { ok: true, apiVersion: API_VERSION };
  }, { ok: false });

  return { API_VERSION };
}

module.exports = { registerExports, API_VERSION };
