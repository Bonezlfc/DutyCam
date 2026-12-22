'use strict';
/**
 * Game-connection events for dutycam-evidence. The player is always the
 * connection's `source`; nothing a client sends can choose another player.
 *
 *   dutycam:evidence:open     client → server   may this player open the UI?
 *   dutycam:evidence:rpc      client ↔ server   UI actions (actions.js)
 *   dutycam:evidence:capture  client ↔ server   capture lifecycle and game-transport chunks
 */

/* global onNet, source */

const { RateLimiter } = require('./lib/ratelimit');

const LARGE_REPLY = 48 * 1024;

function registerNet({ service, actions, net, log, config, coreResource }) {
  const limiter = new RateLimiter()
    .define('open', 6, 0.5)
    .define('rpc', 30, 10)
    .define('media', 12, 6)
    .define('capture', 12, 2)
    .define('chunk', 40, 6);
  const warned = new Set();
  const bps = config.Transport.gameKBps * 1024;

  const limited = (rule, src) => {
    if (limiter.take(rule, src)) return false;
    if (!warned.has(`${rule}:${src}`)) {
      warned.add(`${rule}:${src}`);
      log.warn(`Player ${src} exceeded the ${rule} rate limit; requests are being dropped`);
    }
    return true;
  };

  // Client start-up: command name and key binding, transport hints.
  onNet('dutycam:evidence:hello', () => {
    const src = Number(source);
    if (limited('open', src)) return;
    net.send(src, 'dutycam:evidence:hello', {
      v: 1,
      command: config.Commands.evidence || null,
      key: config.Commands.evidenceKey,
      keyLabel: service.t('ui_keybind_open'),
      suggestion: service.t('ui_command_help'),
      gameKBps: config.Transport.gameKBps,
      captureEnabled: config.Capture.enabled,
      coreResource: coreResource || 'dutycam-core',
      chatPrefix: service.t('ev_chat_prefix'),
    });
  });

  onNet('dutycam:evidence:open', () => {
    const src = Number(source);
    if (limited('open', src)) return;
    actions.invalidate(src);
    const w = actions.who(src);
    const ok = w.has('access');
    net.send(src, 'dutycam:evidence:open', { v: 1, ok, message: ok ? null : service.t('ev_no_access') });
  });

  onNet('dutycam:evidence:rpc', async (reqId, action, data) => {
    const src = Number(source);
    if (typeof reqId !== 'number' || typeof action !== 'string' || action.length > 32) return;
    const rule = action === 'media.read' ? 'media' : 'rpc';
    if (limited(rule, src)) { net.send(src, 'dutycam:evidence:rpc', { v: 1, reqId, ok: false, error: 'rate_limited' }); return; }
    const reply = await actions.handle(src, action, data);
    const payload = Object.assign({ v: 1, reqId }, reply);
    const size = JSON.stringify(payload).length;
    if (size > LARGE_REPLY) net.sendLatent(src, 'dutycam:evidence:rpc', payload, bps);
    else net.send(src, 'dutycam:evidence:rpc', payload);
  });

  onNet('dutycam:evidence:capture', async (op, data) => {
    const src = Number(source);
    if (typeof op !== 'string' || !data || typeof data !== 'object') return;
    try {
      if (op === 'chunk') {
        if (limited('chunk', src)) { net.send(src, 'dutycam:evidence:capture', { v: 1, op: 'ack', id: data.id, seq: data.seq, ok: false, reason: 'rate_limited' }); return; }
        const r = await service.onClientChunk(src, data);
        net.send(src, 'dutycam:evidence:capture', { v: 1, op: 'ack', id: data.id, seq: data.seq, ok: !!r.ok, next: r.next === undefined ? null : r.next, reason: r.reason || null });
        return;
      }
      if (limited('capture', src)) return;
      if (op === 'started') await service.onClientStarted(src, data);
      else if (op === 'complete') await service.onClientComplete(src, data);
      else if (op === 'error') await service.onClientError(src, data);
    } catch (e) {
      log.error(`Capture message ${op} from ${src} failed: ${e && e.stack ? e.stack : e}`);
    }
  });

  return { limiter, forget: (src) => { for (const k of [...warned]) if (k.endsWith(`:${src}`)) warned.delete(k); } };
}

module.exports = { registerNet };
