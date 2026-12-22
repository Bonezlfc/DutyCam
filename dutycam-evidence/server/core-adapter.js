'use strict';
/**
 * Guarded access to dutycam-core. Every call checks that core is started and
 * catches errors, so a missing or restarting core never breaks evidence:
 * existing evidence stays browsable and new recordings simply wait.
 */

const CACHE_MS = 30000;

function createCoreAdapter({ resource, getState, call, log, now }) {
  const clock = now || Date.now;
  let cache = { departments: null, serviceTypes: null, triggers: null, at: 0 };
  let warned = false;

  const available = () => getState(resource) === 'started';
  const safeCall = (name, args, fallback) => {
    if (!available()) return fallback;
    try {
      const r = call(resource, name, args);
      return r === undefined ? fallback : r;
    } catch (e) {
      if (!warned) { log.warn(`dutycam-core export ${name} failed: ${e && e.message ? e.message : e}`); warned = true; }
      return fallback;
    }
  };
  const cached = (key, name) => {
    if (!cache[key] || clock() - cache.at > CACHE_MS) {
      const v = safeCall(name, [], null);
      if (Array.isArray(v)) { cache[key] = v; cache.at = clock(); }
    }
    return cache[key] || [];
  };

  return {
    resource,
    available,
    apiVersion: () => safeCall('GetApiVersion', [], null),
    context: (src) => safeCall('GetPlayerContext', [src], null),
    hasPermission: (src, node) => safeCall('HasPermission', [src, node], false) === true,
    departments: () => cached('departments', 'GetDepartments'),
    serviceTypes: () => cached('serviceTypes', 'GetServiceTypes'),
    triggers: () => cached('triggers', 'GetTriggers'),
    activeSessions: () => safeCall('GetActiveSessions', [], []) || [],
    notify: (src, text, type) => safeCall('Notify', [src, text, type], false),
    registerProvider: (info) => safeCall('RegisterEvidenceProvider', [info], { ok: false }),
    invalidate() { cache = { departments: null, serviceTypes: null, triggers: null, at: 0 }; warned = false; },
    triggerLabel(id) {
      if (!id) return '';
      if (id === 'continuation') return 'Continued recording';
      const t = this.triggers().find((x) => x.id === id);
      return t ? t.label : id;
    },
  };
}

module.exports = { createCoreAdapter };
