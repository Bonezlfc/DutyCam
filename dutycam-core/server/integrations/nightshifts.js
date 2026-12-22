'use strict';
/**
 * Optional Night Shifts MDT ("night_shifts_mdt", Nights Software — the ERS
 * CAD/MDT) adapter. Server-side only:
 *   - shift state, department and callsign via GetUserShiftData(serverId)
 *   - department list via GetDepartments()
 *   - MDT permissions via HasPermissionByServerId(serverId, permission)
 *   - calls via the callCreated/callUpdated events and GetActiveCalls()
 *
 * Night Shifts has no shift start/end event, so shift state is reconciled on
 * an interval (Config.Integrations.nightshifts.reconcileIntervalMs).
 * Reference: https://docs.nights-software.com/resources/night-shifts/
 */

/* global on */

const { sanitizeText } = require('../lib/util');

const CLOSED_STATUS = /^(closed|complete|completed|cleared|cancel+ed|ended|archived)$/i;

/** Collects server ids of units assigned to a call (shape is not documented). */
function assignedServerIds(call) {
  const out = new Set();
  if (!call || typeof call !== 'object') return out;
  const units = call.assignedUnits || call.units || call.attachedUnits;
  if (!units || typeof units !== 'object') return out;
  const visit = (u) => {
    if (!u || typeof u !== 'object') return;
    const id = Number(u.serverId !== undefined ? u.serverId : u.source !== undefined ? u.source : u.playerId);
    if (Number.isInteger(id) && id > 0) out.add(id);
  };
  if (Array.isArray(units)) units.forEach(visit); else Object.values(units).forEach(visit);
  return out;
}

function callContext(callId, call) {
  const c = call && typeof call === 'object' ? call : {};
  const s = (v, n) => (typeof v === 'string' && v.trim() ? sanitizeText(v, n || 96) : typeof v === 'number' ? v : undefined);
  const out = {
    id: s(c.callNumber, 32) || s(c.id, 32) || s(callId, 32),
    title: s(c.title) || s(c.nature) || s(c.callType) || s(c.type),
    priority: s(c.priority, 16),
    postal: s(c.postal, 16),
    street: s(c.street) || s(c.location),
    status: s(c.status, 24),
  };
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

function createNightShiftsIntegration({ core, config, log, fivem, callExport }) {
  const cfg = config.Integrations.nightshifts;
  const noop = { name: 'nightshifts', onClientReport() {}, active: () => false, stop() {} };
  if (!cfg.enabled) return noop;

  const res = cfg.resource;
  const running = () => fivem.resourceState(res) === 'started';
  let deptCache = { at: 0, byId: new Map() };
  let wasRunning = false;

  function departments() {
    if (Date.now() - deptCache.at < 300000 && deptCache.byId.size) return deptCache.byId;
    const list = callExport(res, 'GetDepartments', [], null);
    const byId = new Map();
    if (Array.isArray(list)) for (const d of list) if (d && d.id !== undefined) byId.set(String(d.id), d);
    deptCache = { at: Date.now(), byId };
    return byId;
  }

  function mapDepartment(nsDepartmentId) {
    const d = departments().get(String(nsDepartmentId));
    if (!d) return { departmentId: null, short: null };
    const short = typeof d.departmentShortName === 'string' ? d.departmentShortName : null;
    if (short && cfg.departmentMap[short]) return { departmentId: cfg.departmentMap[short], short };
    const type = typeof d.departmentType === 'string' ? d.departmentType.toLowerCase() : null;
    return { departmentId: (type && cfg.departmentTypeDepartments[type]) || null, short };
  }

  function computeGrants(p, data) {
    const grants = new Set();
    for (const [perm, nodes] of Object.entries(cfg.permissionMap)) {
      if (callExport(res, 'HasPermissionByServerId', [p.src, perm], false) === true) nodes.forEach((n) => grants.add(n));
    }
    const level = data ? Number(data.adminLevel) : NaN;
    if (Number.isFinite(level)) {
      for (const [min, nodes] of Object.entries(cfg.adminLevelMap)) if (level >= Number(min)) nodes.forEach((n) => grants.add(n));
    }
    return grants;
  }

  function reconcilePlayer(p) {
    const data = callExport(res, 'GetUserShiftData', [p.src], null);
    const ns = p.integrations.nightshifts;
    const before = JSON.stringify([ns.onShift, ns.callsign, ns.nickName, ns.userName, ns.departmentShortName]);
    const onShift = !!(data && data.isOnShift);
    const mapped = onShift ? mapDepartment(data.departmentId) : { departmentId: null, short: null };
    ns.onShift = onShift;
    ns.callsign = onShift && typeof data.callsign === 'string' ? sanitizeText(data.callsign, 16) : null;
    ns.nickName = data && typeof data.nickName === 'string' ? sanitizeText(data.nickName, 40) : null;
    ns.userName = data && typeof data.userName === 'string' ? sanitizeText(data.userName, 40) : null;
    ns.departmentShortName = mapped.short;
    if (!onShift) clearCall(p);

    const grants = computeGrants(p, data);
    const grantsChanged = grants.size !== p.grants.size || [...grants].some((g) => !p.grants.has(g));
    p.grants = grants;

    if (cfg.dutySync) core.setDutySource(p.src, 'nightshifts', onShift ? { departmentId: mapped.departmentId, detail: { callsign: ns.callsign } } : null);
    if (grantsChanged) core.refreshPlayer(p.src);
    else if (before !== JSON.stringify([ns.onShift, ns.callsign, ns.nickName, ns.userName, ns.departmentShortName])) core.pushState(p.src);
  }

  function setCall(p, callId, call) {
    const ns = p.integrations.nightshifts;
    const ctx = callContext(callId, call);
    if (ns.activeCallId === String(callId)) return;
    ns.activeCallId = String(callId);
    if (cfg.linkActiveCall) core.setIncident(p.src, { id: `CAD-${ctx.id}`, label: ctx.title || 'CAD call', source: 'nightshifts' });
    core.fireTrigger(p.src, 'cad_call', 'start', { call: ctx });
  }

  function clearCall(p) {
    const ns = p.integrations.nightshifts;
    if (!ns.activeCallId) return;
    ns.activeCallId = null;
    core.fireTrigger(p.src, 'cad_call', 'stop');
    if (p.incident && p.incident.source === 'nightshifts') core.setIncident(p.src, null);
  }

  function handleCall(callId, call) {
    if (!running() || callId === undefined || callId === null) return;
    const closed = call && typeof call.status === 'string' && CLOSED_STATUS.test(call.status);
    const units = closed ? new Set() : assignedServerIds(call);
    for (const p of core.players.all()) {
      const ns = p.integrations.nightshifts;
      if (!ns.onShift) continue;
      if (units.has(p.src)) setCall(p, callId, call);
      else if (ns.activeCallId === String(callId)) clearCall(p);
    }
  }

  function reconcileCalls() {
    const calls = callExport(res, 'GetActiveCalls', [], null);
    if (!Array.isArray(calls)) return;
    const byPlayer = new Map();
    for (const call of calls) {
      if (!call || (typeof call.status === 'string' && CLOSED_STATUS.test(call.status))) continue;
      const id = call.id !== undefined ? call.id : call.callId;
      for (const src of assignedServerIds(call)) if (!byPlayer.has(src)) byPlayer.set(src, { id, call });
    }
    for (const p of core.players.all()) {
      if (!p.integrations.nightshifts.onShift) continue;
      const hit = byPlayer.get(p.src);
      if (hit) setCall(p, hit.id, hit.call);
      else clearCall(p);
    }
  }

  function tick() {
    const isRunning = running();
    if (!isRunning) {
      if (wasRunning) {
        log.info('Night Shifts stopped — clearing its duty, permissions and calls');
        for (const p of core.players.all()) {
          clearCall(p);
          p.integrations.nightshifts = {};
          if (p.grants.size) { p.grants = new Set(); core.refreshPlayer(p.src); }
          core.setDutySource(p.src, 'nightshifts', null);
        }
        deptCache = { at: 0, byId: new Map() };
      }
      wasRunning = false;
      return;
    }
    wasRunning = true;
    for (const p of core.players.all()) {
      if (!p.ready) continue;
      try { reconcilePlayer(p); } catch (e) { log.warn(`Night Shifts reconcile failed for ${p.src}: ${e.message}`); }
    }
    try { reconcileCalls(); } catch (e) { log.warn(`Night Shifts call reconcile failed: ${e.message}`); }
  }

  on('nightshifts:mdt:server:callCreated', (callId, call) => handleCall(callId, call));
  on('nightshifts:mdt:server:callUpdated', (callId, call) => handleCall(callId, call));

  const timer = setInterval(tick, cfg.reconcileIntervalMs);
  setTimeout(tick, 2000);
  log.info(`Night Shifts integration ready (resource "${res}" is ${running() ? 'running' : 'not running — waiting'})`);

  return {
    name: 'nightshifts',
    active: running,
    onClientReport() {},
    /** Re-check one player right away (e.g. after they loaded in). */
    refresh(src) { const p = core.players.get(src); if (p && running()) { try { reconcilePlayer(p); } catch (e) { /* logged next tick */ } } },
    stop() { clearInterval(timer); },
  };
}

module.exports = { createNightShiftsIntegration, assignedServerIds, callContext };
