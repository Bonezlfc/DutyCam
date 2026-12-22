'use strict';
/**
 * DutyCam structured logger.
 * Levels: debug < info < warn < error < critical. FiveM console colour codes (^n).
 * Identifiers are shortened unless showFullIdentifiers is enabled.
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, critical: 50 };
const COLOURS = { debug: '^5', info: '^2', warn: '^3', error: '^1', critical: '^1' };

function safeStringify(value) {
  try {
    const seen = new WeakSet();
    return JSON.stringify(value, (k, v) => {
      if (typeof v === 'object' && v !== null) {
        if (seen.has(v)) return '[circular]';
        seen.add(v);
      }
      if (typeof v === 'string' && v.length > 300) return v.slice(0, 300) + '…';
      return v;
    });
  } catch (e) {
    return '[unserialisable]';
  }
}

/** Shortens "license:abcdef0123456789" to "license:abcd…89". */
function shortIdentifier(id) {
  if (typeof id !== 'string') return String(id);
  const i = id.indexOf(':');
  if (i < 0) return id.length > 8 ? id.slice(0, 4) + '…' + id.slice(-2) : id;
  const type = id.slice(0, i);
  const value = id.slice(i + 1);
  if (value.length <= 8) return id;
  return `${type}:${value.slice(0, 4)}…${value.slice(-2)}`;
}

function createLogger(options) {
  const opts = Object.assign({ name: 'DutyCam', level: 'info', print: console.log, showFullIdentifiers: false }, options || {});
  const state = { threshold: LEVELS[opts.level] || LEVELS.info, sinks: [] };

  function emit(level, message, data) {
    if (LEVELS[level] < state.threshold) return;
    const tail = data === undefined ? '' : ' ' + safeStringify(data);
    const label = level === 'critical' ? 'CRITICAL' : level.toUpperCase();
    try { opts.print(`${COLOURS[level]}[${opts.name}] ${label}^7 ${message}${tail}`); } catch (e) { /* console unavailable */ }
    for (const sink of state.sinks) {
      try { sink({ ts: Date.now(), level, name: opts.name, message, data }); } catch (e) { /* sink failures never break logging */ }
    }
  }

  const logger = {
    debug: (m, d) => emit('debug', m, d),
    info: (m, d) => emit('info', m, d),
    warn: (m, d) => emit('warn', m, d),
    error: (m, d) => emit('error', m, d),
    critical: (m, d) => emit('critical', m, d),
    setLevel(level) { if (LEVELS[level]) state.threshold = LEVELS[level]; },
    isDebug() { return state.threshold <= LEVELS.debug; },
    addSink(fn) { state.sinks.push(fn); },
    /** Formats an identifier for logs according to the privacy setting. */
    id(identifier) { return opts.showFullIdentifiers ? String(identifier) : shortIdentifier(identifier); },
    setShowFullIdentifiers(v) { opts.showFullIdentifiers = !!v; },
    child(name) {
      const c = createLogger(Object.assign({}, opts, { name: `${opts.name}:${name}` }));
      c.setLevel(Object.keys(LEVELS).find((k) => LEVELS[k] === state.threshold));
      for (const s of state.sinks) c.addSink(s);
      return c;
    },
  };
  return logger;
}

module.exports = { createLogger, shortIdentifier, LEVELS };
