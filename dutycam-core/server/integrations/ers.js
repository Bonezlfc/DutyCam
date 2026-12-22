'use strict';
/**
 * Optional ERS (Nights Software "night_ers") adapter.
 *
 * Uses ERS's documented integration events (triggered by the ERS client, so
 * `source` is the player): shift toggles, callouts, pullovers and pursuits.
 * The DutyCam client adds a polling fallback using ERS client exports and
 * reports through `dutycam:core:integration`. Nothing here runs unless the
 * ERS resource is started; DutyCam works the same without it.
 *
 * Reference: https://docs.nights-software.com/resources/ers/
 */

/* global onNet, source */

const { RateLimiter } = require('../lib/ratelimit');
const { sanitizeText } = require('../lib/util');

const ERS_LEVELS = ['ers_callout', 'ers_pursuit', 'ers_pullover', 'ers_tracking'];

/** ERS does not document the callout table; extract what we can, defensively. */
function calloutContext(data) {
  if (!data || typeof data !== 'object') return {};
  const pick = (...keys) => {
    for (const k of keys) {
      const v = data[k];
      if (typeof v === 'string' && v.trim()) return sanitizeText(v, 96);
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    }
    return undefined;
  };
  const out = {
    id: pick('id', 'calloutId', 'callId', 'uniqueId', 'Id', 'ID'),
    title: pick('title', 'name', 'calloutName', 'Name', 'Title', 'type'),
    description: pick('description', 'details', 'Description'),
    priority: pick('priority', 'Priority', 'code'),
    postal: pick('postal', 'Postal', 'postalCode'),
    street: pick('street', 'streetName', 'location', 'address', 'Street'),
    zone: pick('zone', 'area', 'Zone'),
  };
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

function vehicleContext(vehicle) {
  if (!vehicle || typeof vehicle !== 'object') return {};
  const out = {};
  const plate = vehicle.plate || vehicle.licensePlate || vehicle.Plate;
  const model = vehicle.model || vehicle.modelName || vehicle.displayName || vehicle.Model;
  if (typeof plate === 'string') out.plate = sanitizeText(plate, 16);
  if (typeof model === 'string') out.model = sanitizeText(model, 32);
  return out;
}

function createErsIntegration({ core, config, log, fivem }) {
  const cfg = config.Integrations.ers;
  const noop = { onClientReport() {}, name: 'ers', active: () => false };
  if (!cfg.enabled) return noop;

  const running = () => fivem.resourceState(cfg.resource) === 'started';
  const limiter = new RateLimiter().define('ers', 20, 4);
  const deptFor = (serviceType) => cfg.serviceTypeDepartments[String(serviceType || '').toLowerCase()] || null;

  function setShift(src, onShift, serviceType, via) {
    const p = core.players.get(src);
    if (!p) return;
    const st = typeof serviceType === 'string' ? serviceType.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24) : null;
    const ers = p.integrations.ers;
    if (ers.onShift === !!onShift && (!onShift || ers.serviceType === st)) return;
    ers.onShift = !!onShift;
    ers.serviceType = onShift ? st : null;
    log.debug(`ERS shift ${onShift ? 'started' : 'ended'} for ${src} (${st || '-'}, via ${via})`);
    if (cfg.dutySync) core.setDutySource(src, 'ers', onShift ? { departmentId: deptFor(st), detail: { serviceType: st, via } } : null);
    if (!onShift) {
      for (const t of ERS_LEVELS) core.fireTrigger(src, t, 'stop');
      endCallout(src);
    }
  }

  function endCallout(src) {
    const p = core.players.get(src);
    if (!p) return;
    p.integrations.ers.callout = null;
    core.fireTrigger(src, 'ers_callout', 'stop');
    if (p.incident && p.incident.source === 'ers') core.setIncident(src, null);
  }

  function on(event, handler) {
    onNet(event, (...args) => {
      const src = Number(source);
      if (!src || !core.players.has(src) || !running()) return;
      if (!limiter.take('ers', src)) return;
      try { handler(src, ...args); } catch (e) { log.error(`ERS handler ${event} failed: ${e && e.stack ? e.stack : e}`); }
    });
  }

  on('ErsIntegration::OnToggleShift', (src, isOnShift, serviceType) => setShift(src, isOnShift === true, serviceType, 'event'));

  on('ErsIntegration::OnAcceptedCalloutOffer', (src, data) => {
    const ctx = calloutContext(data);
    const p = core.players.get(src);
    p.integrations.ers.callout = ctx;
    // Attach the incident first so the session's start metadata includes it.
    if (cfg.attachCalloutMetadata && ctx.id !== undefined) {
      core.setIncident(src, { id: `ERS-${ctx.id}`, label: ctx.title || 'ERS callout', source: 'ers' });
    }
    core.fireTrigger(src, 'ers_callout', 'start', { callout: ctx });
  });

  on('ErsIntegration::OnArrivedAtCallout', (src, data) => {
    const ctx = Object.assign(calloutContext(data), { arrived: true });
    const p = core.players.get(src);
    p.integrations.ers.callout = Object.assign({}, p.integrations.ers.callout || {}, ctx);
    core.fireTrigger(src, 'ers_callout', 'start', { callout: p.integrations.ers.callout });
  });

  on('ErsIntegration::OnEndedACallout', (src) => endCallout(src));
  // ERS spells this event "Succesfully".
  on('ErsIntegration::OnCalloutCompletedSuccesfully', (src) => endCallout(src));

  on('ErsIntegration::OnPullover', (src, pedData, vehicleData) => {
    core.fireTrigger(src, 'ers_pullover', 'start', { vehicle: vehicleContext(vehicleData) });
  });
  on('ErsIntegration::OnPulloverEnded', (src) => core.fireTrigger(src, 'ers_pullover', 'stop'));
  on('ErsIntegration::OnPursuitStarted', (src) => core.fireTrigger(src, 'ers_pursuit', 'start'));
  on('ErsIntegration::OnPursuitEnded', (src) => core.fireTrigger(src, 'ers_pursuit', 'stop'));

  log.info(`ERS integration ready (resource "${cfg.resource}" is ${running() ? 'running' : 'not running — waiting'})`);

  return {
    name: 'ers',
    active: running,
    /** Polling fallback from the DutyCam client (ERS client exports). */
    onClientReport(src, data) {
      if (!running()) return;
      if (typeof data.onShift === 'boolean') setShift(src, data.onShift, data.serviceType, 'client');
    },
    /** ERS stopped: drop its duty and triggers for everyone. */
    reset() {
      for (const p of core.players.all()) if (p.integrations.ers.onShift) setShift(p.src, false, null, 'resource_stop');
    },
  };
}

module.exports = { createErsIntegration, calloutContext, vehicleContext };
