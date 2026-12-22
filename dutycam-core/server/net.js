'use strict';
/**
 * Client → server net events. Every handler is rate limited per player,
 * validates its payload shape, and only ever acts on the calling player
 * (`source`) — clients can never act on someone else.
 */

/* global onNet, source */

const { RateLimiter } = require('./lib/ratelimit');

const ACTIONS_CAMERA = new Set(['toggle', 'on', 'off']);
const ACTIONS_RECORD = new Set(['toggle', 'start', 'stop']);
const ACTIONS_TRIGGER = new Set(['pulse', 'start', 'stop']);
const ACTIONS_DUTY = new Set(['toggle', 'on', 'off']);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function registerNet(core, log, integrations) {
  const limiter = new RateLimiter()
    .define('hello', 3, 0.2)
    .define('control', 6, 2)        // camera / record / duty keys
    .define('trigger', 20, 5)       // client detectors
    .define('save', 5, 1)           // settings / profile writes
    .define('integration', 10, 2);

  const warned = new Map();
  function guard(name, rule, handler) {
    onNet(name, (payload) => {
      const src = Number(source);
      if (!src) return;
      if (!limiter.take(rule, src)) {
        const v = limiter.violationsOf(src);
        if (v === 1 || v % 50 === 0) log.warn(`Rate limit hit by player ${src} on ${name} (${v} total)`);
        if (rule === 'control' || rule === 'save') {
          const now = Date.now();
          if (!warned.has(src) || now - warned.get(src) > 5000) { warned.set(src, now); core.notify(src, 'rate_limited', null, 'warning'); }
        }
        return;
      }
      if (name !== 'dutycam:core:hello' && !core.players.has(src)) return;
      try {
        handler(src, isObj(payload) ? payload : {});
      } catch (e) {
        log.error(`Handler ${name} failed for player ${src}: ${e && e.stack ? e.stack : e}`);
      }
    });
  }

  const reply = (src, req, result) => {
    if (typeof req !== 'number' && typeof req !== 'string') return;
    core.net.send(src, 'dutycam:core:reply', { v: 1, req, ok: !!result.ok, reason: result.reason || null, message: result.message || null, rejected: result.rejected || [] });
  };

  guard('dutycam:core:hello', 'hello', (src) => core.hello(src));

  guard('dutycam:core:camera', 'control', (src, p) => {
    if (!ACTIONS_CAMERA.has(p.action)) return;
    const player = core.players.get(src);
    if (p.action === 'toggle' || (p.action === 'on') !== player.camera.active) core.toggleCamera(src);
  });

  guard('dutycam:core:record', 'control', (src, p) => {
    if (!ACTIONS_RECORD.has(p.action)) return;
    core.recordCommand(src, p.action);
  });

  guard('dutycam:core:duty', 'control', (src, p) => {
    if (!ACTIONS_DUTY.has(p.action)) return;
    const dept = typeof p.department === 'string' && /^[a-z][a-z0-9_]{0,31}$/.test(p.department) ? p.department : null;
    reply(src, p.req, core.dutyCommand(src, p.action, dept));
  });

  guard('dutycam:core:trigger', 'trigger', (src, p) => {
    if (typeof p.id !== 'string' || p.id.length > 64 || !ACTIONS_TRIGGER.has(p.action)) return;
    if (p.id === 'weapon_discharge' && !core.weaponAllowed(p.context && p.context.weapon)) return;
    const r = core.clientTrigger(src, p.id, p.action, isObj(p.context) ? p.context : {});
    if (!r.ok && r.reason === 'not_client_reportable') log.debug(`Player ${src} reported non-reportable trigger "${p.id}"`);
  });

  guard('dutycam:core:prefs', 'save', (src, p) => {
    if (p.reset === true) { reply(src, p.req, core.resetPrefs(src)); return; }
    if (!isObj(p.changes)) return;
    reply(src, p.req, core.savePrefs(src, p.changes));
  });

  guard('dutycam:core:profile', 'save', (src, p) => {
    if (!isObj(p.profile)) return;
    reply(src, p.req, core.saveProfile(src, p.profile));
  });

  guard('dutycam:core:integration', 'integration', (src, p) => {
    if (typeof p.source !== 'string' || !isObj(p.data)) return;
    const handler = integrations[p.source];
    if (handler && typeof handler.onClientReport === 'function') handler.onClientReport(src, p.data);
  });

  return { limiter, forget: (src) => { limiter.forget(src); warned.delete(src); } };
}

module.exports = { registerNet };
