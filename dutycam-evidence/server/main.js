'use strict';
/**
 * dutycam-evidence server bootstrap: config → storage → recovery → wiring.
 * Runs without dutycam-core (existing evidence stays browsable); new
 * recordings start once core is running.
 */

/* global GetResourcePath, GetCurrentResourceName, GetResourceState, on, emit, emitNet, TriggerLatentClientEvent,
   RegisterCommand, SetHttpHandler, GetConvar, LoadResourceFile, getPlayerIdentifiers, GetPlayerName, DoesPlayerExist,
   IsPlayerAceAllowed, GetResourceKvpString, SetResourceKvp, getPlayers, source */

const path = require('path');

const ROOT = GetResourcePath(GetCurrentResourceName());
const load = (rel) => require(path.join(ROOT, rel));

const { loadConfig } = load('server/config/schema.js');
const { formatIssues } = load('server/lib/schema.js');
const { createLogger } = load('server/lib/logger.js');
const { createPaths } = load('server/store/paths.js');
const { AuditLog } = load('server/store/audit.js');
const { RecordStore } = load('server/store/records.js');
const { UploadManager } = load('server/store/uploads.js');
const { createTokens, resolveSecret } = load('server/auth/tokens.js');
const { createAccess } = load('server/auth/access.js');
const { createCoreAdapter } = load('server/core-adapter.js');
const { EvidenceService } = load('server/service.js');
const { createActions } = load('server/actions.js');
const { createHttpHandler } = load('server/http.js');
const { registerNet } = load('server/net.js');
const { importLegacy } = load('server/migrate.js');
const { registerExports } = load('server/api.js');

const RESOURCE = GetCurrentResourceName();
const VERSION = '1.0.0';
const CORE = GetConvar('dutycam_core_resource', 'dutycam-core');
const boot = createLogger({ name: 'dutycam-evidence', level: 'info' });

function readBundle() {
  try {
    const b = global.exports[RESOURCE].__dutycamEvidenceConfigBundle();
    return b && typeof b === 'object' ? b : null;
  } catch (e) { return null; }
}

/** True when the current event came from a client (local server events have no source). */
const fromClient = () => {
  const s = global.source;
  return s !== undefined && s !== null && String(s) !== '' && Number(s) > 0;
};

function licenseOf(src) {
  try {
    const ids = getPlayerIdentifiers(String(src)) || [];
    return ids.find((i) => i.startsWith('license:')) || null;
  } catch (e) { return null; }
}

function start(bundle) {
  const { config, issues } = loadConfig(bundle.config);
  const log = createLogger({ name: 'dutycam-evidence', level: config.Logging.level, showFullIdentifiers: config.Logging.showFullIdentifiers });
  if (issues.length) {
    const errors = issues.filter((i) => i.severity === 'error').length;
    log[errors ? 'error' : 'warn'](`Configuration has ${errors} error(s) and ${issues.length - errors} warning(s):\n${formatIssues(issues).join('\n')}`);
  }
  const locales = bundle.locales || {};
  const strings = Object.assign({}, locales.en || {}, locales[config.General.locale] || {});

  // ── Storage ──
  const root = config.Storage.path ? path.resolve(config.Storage.path) : path.join(ROOT, 'data');
  const paths = createPaths(root);
  const probe = paths.probe();
  if (!probe.ok) {
    log.critical(`Evidence storage is not writable: ${root} (${probe.error}). `
      + (config.Storage.path ? `Add "add_filesystem_permission ${RESOURCE} write ${root}" to server.cfg, or clear Config.Storage.path to use the resource's own data folder.` : 'Check the folder permissions.'));
    on('dutycam:evidence:open', () => {});
    return;
  }

  const clock = { now: Date.now };
  const kv = {
    getJson: (k) => { try { const s = GetResourceKvpString(k); return s ? JSON.parse(s) : null; } catch (e) { return null; } },
    setJson: (k, v) => SetResourceKvp(k, JSON.stringify(v)),
  };
  const audit = new AuditLog({ dir: paths.audit, log, clock });
  const chain = audit.load();
  const records = new RecordStore({ paths, log });
  const uploads = new UploadManager({ paths, log, clock, maxBytes: config.Storage.maxFileSizeMB * 1024 * 1024 });
  const secret = resolveSecret({ convar: GetConvar('dutycam_evidence_secret', ''), kvGet: (k) => GetResourceKvpString(k), kvSet: (k, v) => SetResourceKvp(k, v), log });
  const tokens = createTokens(secret.secret, clock);
  const core = createCoreAdapter({
    resource: CORE, getState: GetResourceState, log, now: clock.now,
    call: (res, name, args) => global.exports[res][name](...args),
  });
  const fivem = {
    exists: (src) => { try { return !!DoesPlayerExist(String(src)); } catch (e) { return false; } },
    name: (src) => { try { return GetPlayerName(String(src)) || `Player ${src}`; } catch (e) { return `Player ${src}`; } },
    license: licenseOf,
  };
  const net = {
    send: (src, name, payload) => emitNet(name, Number(src), payload),
    sendLatent: (src, name, payload, bps) => TriggerLatentClientEvent(name, Number(src), bps, payload),
  };
  const service = new EvidenceService({
    config, strings, paths, records, audit, uploads, tokens, core, net, fivem, log, clock,
    emitPublic: (name, payload) => emit(name, payload),
  });
  const access = createAccess({
    config, core: () => core, licenseOf, nameOf: fivem.name,
    isAceAllowed: (src, node) => IsPlayerAceAllowed(String(src), node),
  });
  const actions = createActions({ service, access, core, log, clock, fivem });
  const netCtl = registerNet({ service, actions, net, log, config, coreResource: CORE });
  const nameOfLicense = (lic) => {
    if (!lic) return null;
    for (const s of getPlayers()) if (licenseOf(s) === lic) return fivem.name(s);
    return null;
  };
  SetHttpHandler(createHttpHandler({ service, tokens, log, now: clock.now, nameOf: nameOfLicense }));

  // ── Core events (local server events only) ──
  let ready = false;
  const queue = [];
  const whenReady = (fn) => (payload) => {
    if (fromClient()) return;
    if (ready) fn(payload); else queue.push(() => fn(payload));
  };
  const guard = (p) => { if (p && typeof p.catch === 'function') p.catch((e) => log.error(e && e.stack ? e.stack : String(e))); };
  on('dutycam:v1:session:started', whenReady((p) => guard(service.onSessionStarted(p))));
  on('dutycam:v1:session:updated', whenReady((p) => service.onSessionUpdated(p)));
  on('dutycam:v1:session:stopping', whenReady((p) => service.onSessionUpdated(p)));
  on('dutycam:v1:session:stopped', whenReady((p) => guard(service.onSessionStopped(p))));
  on('dutycam:v1:incident:changed', whenReady((p) => service.onIncidentChanged(p)));

  on('playerDropped', () => {
    const src = Number(source);
    service.onPlayerDropped(src);
    netCtl.forget(src);
    actions.invalidate(src);
  });

  const registerWithCore = () => {
    if (!core.available()) return false;
    const r = core.registerProvider({ version: VERSION });
    if (r && r.ok) log.info(`Connected to ${CORE} (API v${r.apiVersion})`);
    return !!(r && r.ok);
  };
  on('onResourceStart', (name) => {
    if (name !== CORE) return;
    core.invalidate();
    setTimeout(() => { if (registerWithCore() && ready) guard(service.attachActiveSessions()); }, 500);
  });
  on('onResourceStop', (name) => {
    if (name === RESOURCE) { guard(service.shutdown()); return; }
    if (name === CORE) { core.invalidate(); log.warn(`${CORE} stopped — new recordings will start when it is running again`); }
  });

  registerExports({ records, isReady: () => ready, log });

  // ── Admin console command ──
  let importing = false;
  if (config.Commands.admin) {
    RegisterCommand(config.Commands.admin, (src, args) => {
      const reply = (msg) => {
        if (Number(src) === 0) log.info(msg);
        else net.send(Number(src), 'dutycam:evidence:notify', { v: 1, text: msg, type: 'info' });
      };
      const sub = String(args[0] || 'status').toLowerCase();
      const by = Number(src) === 0 ? { type: 'console', name: 'Server console' } : { type: 'player', src: Number(src), name: fivem.name(src), license: licenseOf(src) };
      if (sub === 'status') {
        const u = service.usage();
        const GB = 1024 * 1024 * 1024;
        reply(`DutyCam Evidence ${VERSION}: ${records.index.size} item(s), ${service.captures.size} capturing, ${uploads.list().length} upload(s) open, `
          + `${(u.total / GB).toFixed(2)} GB used${config.Storage.quotaGB ? ` of ${config.Storage.quotaGB} GB` : ''}, core ${core.available() ? 'connected' : 'not running'}, `
          + `transport ${config.Transport.mode}, audit #${audit.seq}`);
        if (Number(src) === 0) log.info(`  storage: ${root} · token secret: ${secret.source}`);
      } else if (sub === 'verify') {
        audit.flush().then(() => audit.verify()).then((r) => {
          audit.append('integrity.audit', by, null, { ok: r.ok, entries: r.entries, problem: r.problem });
          reply(r.ok ? `Audit chain OK (${r.entries} entries)` : `Audit chain BROKEN at #${r.problem.seq} in ${r.problem.file}: ${r.problem.reason}`);
        });
      } else if (sub === 'retention') {
        service.runRetention().then((r) => reply(`Retention: ${r.archived} archived, ${r.trashed} trashed, ${r.purged} purged`));
      } else if (sub === 'import-legacy') {
        if (importing) { reply('A legacy import is already running.'); return; }
        const text = LoadResourceFile(config.Migration.legacyResource, config.Migration.exportFile);
        if (!text) { reply(`No export found at ${config.Migration.legacyResource}/${config.Migration.exportFile}. See docs/MIGRATION.md.`); return; }
        importing = true;
        importLegacy({ text, service, kv, actor: by })
          .then((r) => reply(r.ok ? `Legacy import: ${r.imported} imported, ${r.skipped} already imported, ${r.invalid} invalid` : `Legacy import failed: ${r.error}`))
          .catch((e) => reply(`Legacy import failed: ${e.message}`))
          .finally(() => { importing = false; });
      } else {
        reply(`Usage: ${config.Commands.admin} status | verify | retention | import-legacy`);
      }
    }, true);
  }

  // ── Startup ──
  const startup = (async () => {
    const loaded = await records.load();
    const rec = await service.recover();
    ready = true;
    for (const fn of queue.splice(0)) fn();
    if (registerWithCore()) await service.attachActiveSessions();
    else log.warn(`${CORE} is not running — evidence is browsable; new recordings start once it runs`);
    service.startRetention();
    log.info(`DutyCam Evidence ${VERSION} started — ${loaded.count} item(s) loaded in ${loaded.ms} ms`
      + `${loaded.failed ? `, ${loaded.failed} unreadable` : ''}, audit #${chain.seq}`
      + `${rec.recovered || rec.failed || rec.closed ? `, recovered ${rec.recovered} upload(s), ${rec.failed} failed, ${rec.closed} interrupted` : ''}`);
    if (secret.source === 'generated') log.info('Generated a new token secret (stored in KVP). Set the convar dutycam_evidence_secret to manage it yourself.');
  })().catch((e) => log.critical(`Startup failed: ${e && e.stack ? e.stack : e}`));

  return { service, actions, records, audit, uploads, config, paths, tokens, startup };
}

let attempts = 0;
function tryStart() {
  const bundle = readBundle();
  if (bundle) {
    try { global.__dutycamEvidence = start(bundle); } catch (e) { boot.critical(`Failed to start: ${e && e.stack ? e.stack : e}`); }
    return;
  }
  if (++attempts > 50) {
    boot.critical('Could not read the configuration from server/bridge.lua. Make sure fxmanifest.lua lists config/*.lua and server/bridge.lua before server/main.js.');
    return;
  }
  setTimeout(tryStart, 100);
}

tryStart();
