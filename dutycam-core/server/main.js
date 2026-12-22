'use strict';
/**
 * dutycam-core server bootstrap. Loads the Lua config through the bridge
 * export, validates it, builds the core service and wires FiveM events.
 */

/* global GetResourcePath, GetCurrentResourceName, GetResourceState, on, onNet, emit, RegisterCommand, source */

const path = require('path');

// Load modules by absolute path so resolution does not depend on how the
// FiveM runtime sets up `require` for server scripts.
const ROOT = GetResourcePath(GetCurrentResourceName());
const load = (rel) => require(path.join(ROOT, rel));

const { loadConfig } = load('server/config/schema.js');
const { formatIssues } = load('server/lib/schema.js');
const { createLogger } = load('server/lib/logger.js');
const { KvStore } = load('server/core/kvstore.js');
const { DutyCamCore } = load('server/core/service.js');
const { fivem, net, kvBackend, callExport } = load('server/fivem.js');
const { registerNet } = load('server/net.js');
const { registerExports } = load('server/api.js');
const { createErsIntegration } = load('server/integrations/ers.js');
const { createNightShiftsIntegration } = load('server/integrations/nightshifts.js');
const { STATE } = load('server/core/sessions.js');

const RESOURCE = GetCurrentResourceName();
const VERSION = '1.0.0';
const boot = createLogger({ name: 'dutycam-core', level: 'info' });

function readBundle() {
  try {
    const b = global.exports[RESOURCE].__dutycamConfigBundle();
    return b && typeof b === 'object' ? b : null;
  } catch (e) {
    return null;
  }
}

function start(bundle) {
  const { config, issues } = loadConfig(bundle.config);
  const log = createLogger({ name: 'dutycam-core', level: config.Logging.level, showFullIdentifiers: config.Logging.showFullIdentifiers });
  if (issues.length) {
    const errors = issues.filter((i) => i.severity === 'error').length;
    log[errors ? 'error' : 'warn'](`Configuration has ${errors} error(s) and ${issues.length - errors} warning(s):\n${formatIssues(issues).join('\n')}`);
  }

  const kv = new KvStore(Object.assign({ prefix: 'dc:', log }, kvBackend));
  const state = { evidenceProvider: null };
  const core = new DutyCamCore({
    config,
    locales: bundle.locales,
    fivem,
    net,
    emitPublic: (name, payload) => emit(name, payload),
    kv,
    log,
    scheduler: { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) },
  });
  core.evidenceAvailable = () => !!state.evidenceProvider && GetResourceState(state.evidenceProvider.resource) === 'started';

  const integrations = {
    ers: createErsIntegration({ core, config, log, fivem }),
    nightshifts: createNightShiftsIntegration({ core, config, log, fivem, callExport }),
  };
  const netCtl = registerNet(core, log, integrations);
  registerExports(core, log, state);

  // ── Player lifecycle ──
  on('playerDropped', () => {
    const src = Number(source);
    core.playerDropped(src);
    netCtl.forget(src);
  });
  on('dutycam:core:__clientReady', () => {}); // reserved

  // ── Server-side shot detection (OneSync) ──
  on('weaponDamageEvent', (sender, data) => {
    const src = Number(sender);
    if (!src || !data || !core.players.has(src)) return;
    core.weaponDamage(src, Number(data.weaponType));
  });

  // ── Admin-defined server event triggers (config/recording.lua → CustomTriggers) ──
  for (const l of core.triggers.serverListeners()) {
    const handler = (...args) => {
      const src = l.playerArg === 0 ? Number(source) : Number(args[l.playerArg - 1]);
      if (!src || !core.players.has(src)) return;
      core.fireTrigger(src, l.trigger, l.action, { event: l.event });
    };
    if (l.playerArg === 0) {
      // Fired by a client (TriggerServerEvent): `source` is the player.
      onNet(l.event, handler);
    } else {
      on(l.event, handler);
    }
    log.debug(`Custom trigger ${l.trigger} listens to server event ${l.event}`);
  }

  // ── Resource lifecycle ──
  on('onResourceStop', (name) => {
    if (name === RESOURCE) {
      core.shutdown();
      kv.flushNow();
      if (integrations.nightshifts.stop) integrations.nightshifts.stop();
      return;
    }
    const removed = core.triggers.unregisterResource(name);
    for (const id of removed) core.sessions.clearTrigger(id);
    if (removed.length) log.info(`Removed ${removed.length} trigger(s) registered by ${name}`);
    if (state.evidenceProvider && state.evidenceProvider.resource === name) {
      log.warn(`Evidence provider ${name} stopped — recordings are indicator-only until it starts again`);
      state.evidenceProvider = null;
      for (const p of core.players.all()) core.pushState(p.src);
    }
    if (name === config.Integrations.ers.resource && integrations.ers.reset) integrations.ers.reset();
  });

  // ── Admin console command ──
  RegisterCommand('dutycamadmin', (src, args) => {
    const reply = (msg) => {
      if (Number(src) === 0) log.info(msg);
      else core.net.send(Number(src), 'dutycam:core:notify', { v: 1, key: null, text: msg, type: 'info' });
    };
    const sub = String(args[0] || 'status').toLowerCase();
    if (sub === 'status') {
      const players = core.players.all();
      const rec = players.filter((p) => core.sessions.getState(p.src) !== STATE.IDLE);
      reply(`DutyCam ${VERSION}: ${players.length} player(s), ${players.filter((p) => p.camera.active).length} camera(s) on, ${rec.length} recording, `
        + `evidence ${core.evidenceAvailable() ? 'connected' : 'not connected'}, ERS ${integrations.ers.active() ? 'running' : 'off'}, Night Shifts ${integrations.nightshifts.active() ? 'running' : 'off'}`);
      if (Number(src) === 0) {
        for (const p of players) {
          const id = core.identity(p);
          log.info(`  [${p.src}] ${id.name} ${id.unitId} duty=${p.duty.onDuty ? p.duty.departmentId : 'off'} camera=${p.camera.active ? 'on' : 'off'} rec=${core.sessions.getState(p.src)}`);
        }
      }
      return;
    }
    const target = Number(args[1]);
    if (!core.players.has(target)) { reply('Usage: dutycamadmin status | stop <id> | camera <id> on|off | duty <id> <department|off>'); return; }
    if (sub === 'stop') {
      const r = core.sessions.forceStop(target, 'admin_stop');
      reply(r.ok ? `Stopped recording for ${target}` : `Player ${target} is not recording`);
    } else if (sub === 'camera') {
      const on = String(args[2] || '').toLowerCase() === 'on';
      const r = core.setCamera(target, on, 'admin', { force: true });
      reply(r.ok ? `Camera ${on ? 'on' : 'off'} for ${target}` : `Failed: ${r.reason}`);
    } else if (sub === 'duty') {
      const dept = String(args[2] || 'off').toLowerCase();
      const r = dept === 'off' ? core.setDutySource(target, 'api', null) : core.setDutySource(target, 'api', { departmentId: dept, detail: { by: 'admin' } });
      reply(r.ok ? `Duty updated for ${target}` : `Failed: ${r.reason}`);
    } else reply('Unknown subcommand');
  }, true);

  setInterval(() => netCtl.limiter.prune(600000), 600000);

  const restored = core.loadRestore(10 * 60 * 1000);
  log.info(`DutyCam ${VERSION} started — ${config.Departments.length} department(s), ${Object.keys(config.Profiles).length} profile(s)`
    + (restored ? `, restoring state for ${restored} player(s)` : ''));
  return core;
}

let attempts = 0;
function tryStart() {
  const bundle = readBundle();
  if (bundle) {
    try { start(bundle); } catch (e) { boot.critical(`Failed to start: ${e && e.stack ? e.stack : e}`); }
    return;
  }
  if (++attempts > 50) {
    boot.critical('Could not read the configuration from server/bridge.lua. Make sure fxmanifest.lua lists the config files and server/bridge.lua before server/main.js.');
    return;
  }
  setTimeout(tryStart, 100);
}

tryStart();
