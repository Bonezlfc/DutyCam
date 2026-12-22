'use strict';
/**
 * SessionManager — the authoritative, per-player recording state machine.
 *
 *   idle ──start──► recording ──(only tails / min-duration left)──► stopping ──► idle
 *                       ▲                                              │
 *                       └──────────── any trigger becomes active ──────┘
 *
 * Invariants
 *  - At most ONE session per player. Triggers firing during a session join it.
 *  - Level triggers are active between activate() and deactivate(). When one
 *    ends with stopDelaySeconds > 0 it leaves a "tail" hold.
 *  - Pulse triggers create a hold of holdSeconds; repeats extend it.
 *  - A session stops when no level is active, every hold has expired and the
 *    minimum duration has elapsed. The stop reason records what ended last.
 *  - Long sessions are split at maxDurationSeconds into linked segments.
 *  - All public methods are idempotent with respect to duplicate events.
 *
 * Time and timers are injected (clock / scheduler) so behaviour is testable.
 */

const crypto = require('crypto');

const STATE = Object.freeze({ IDLE: 'idle', RECORDING: 'recording', STOPPING: 'stopping' });
const TAIL = 'tail:';

function defaultId() {
  const t = Date.now().toString(36).toUpperCase();
  return `S-${t}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

class SessionManager {
  /**
   * @param {object} opts
   * @param {{now: () => number}} [opts.clock]
   * @param {{set: (fn: Function, ms: number) => any, clear: (h: any) => void}} [opts.scheduler]
   * @param {(playerId: number, triggerId: string) => (null|{id:string, kind:'level'|'pulse', label:string, enabled:boolean, holdSeconds:number, stopDelaySeconds:number, cooldownSeconds:number})} opts.getTrigger
   * @param {(playerId: number) => {minDurationSeconds:number, maxDurationSeconds:number, allowManualStop:boolean, manualStopSuppresses:boolean}} opts.getPolicy
   * @param {(playerId: number, triggerId: string, ctx: object) => {ok: boolean, reason?: string}} [opts.canStart]
   * @param {(type: string, payload: object) => void} [opts.onEvent]
   * @param {() => string} [opts.newId]
   */
  constructor(opts) {
    this.clock = opts.clock || { now: () => Date.now() };
    this.scheduler = opts.scheduler || { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h) };
    this.getTrigger = opts.getTrigger;
    this.getPolicy = opts.getPolicy;
    this.canStart = opts.canStart || (() => ({ ok: true }));
    this.onEvent = opts.onEvent || (() => {});
    this.newId = opts.newId || defaultId;
    this.players = new Map();
  }

  // ── Public API ────────────────────────────────────────────────────────────

  /** Level trigger became active. */
  activate(playerId, triggerId, ctx) {
    const def = this.getTrigger(playerId, triggerId);
    if (!def || !def.enabled) return { ok: false, reason: 'trigger_disabled' };
    if (def.kind !== 'level') return { ok: false, reason: 'not_a_level_trigger' };
    const p = this._player(playerId);
    const existing = p.levels.get(triggerId);
    if (existing) existing.context = mergeContext(existing.context, ctx);
    else p.levels.set(triggerId, { since: this.clock.now(), context: ctx || {} });
    // A level re-activating removes its own tail; it is live again.
    p.holds.delete(TAIL + triggerId);

    if (p.suppressed.has(triggerId)) return { ok: true, action: 'suppressed' };
    if (p.state === STATE.IDLE) return this._tryStart(p, triggerId, def, ctx);
    const joined = this._join(p, triggerId, def, ctx);
    this._evaluate(p);
    return { ok: true, action: joined ? 'joined' : 'noop', sessionId: p.session.id };
  }

  /** Level trigger ended. */
  deactivate(playerId, triggerId, ctx) {
    const p = this.players.get(playerId);
    if (!p) return { ok: true, action: 'noop' };
    const wasSuppressed = p.suppressed.delete(triggerId);
    const level = p.levels.get(triggerId);
    if (!level) return { ok: true, action: 'noop' };
    p.levels.delete(triggerId);
    if (p.pendingStart && !this._hasActive(p)) this._cancelPending(p);
    if (p.state === STATE.IDLE || wasSuppressed) return { ok: true, action: 'ended' };

    const now = this.clock.now();
    const entry = p.session.triggers.find((t) => t.id === triggerId);
    if (entry) entry.endedAt = now;
    const def = this.getTrigger(playerId, triggerId);
    const delay = def ? def.stopDelaySeconds * 1000 : 0;
    if (delay > 0) p.holds.set(TAIL + triggerId, now + delay);
    p.lastReason = `trigger_ended:${triggerId}`;
    if (ctx && ctx.reason) p.lastReason = `trigger_ended:${triggerId}:${String(ctx.reason).slice(0, 32)}`;
    this._evaluate(p);
    return { ok: true, action: 'ended', sessionId: p.session && p.session.id };
  }

  /** Pulse trigger fired (shot, emergency call…). */
  pulse(playerId, triggerId, ctx) {
    const def = this.getTrigger(playerId, triggerId);
    if (!def || !def.enabled) return { ok: false, reason: 'trigger_disabled' };
    if (def.kind !== 'pulse') return { ok: false, reason: 'not_a_pulse_trigger' };
    const p = this._player(playerId);
    const until = this.clock.now() + def.holdSeconds * 1000;
    p.holds.set(triggerId, Math.max(p.holds.get(triggerId) || 0, until));
    p.pulseContext.set(triggerId, mergeContext(p.pulseContext.get(triggerId), ctx));
    if (p.state === STATE.IDLE) return this._tryStart(p, triggerId, def, ctx);
    const joined = this._join(p, triggerId, def, ctx);
    this._evaluate(p);
    return { ok: true, action: joined ? 'joined' : 'extended', sessionId: p.session.id };
  }

  /** Manual start = manual level trigger. */
  manualStart(playerId, ctx) {
    return this.activate(playerId, 'manual', Object.assign({ source: 'manual' }, ctx || {}));
  }

  /**
   * Manual stop. Immediate (ignores minimum duration). Respects allowManualStop
   * unless opts.override is true (supervisor permission or API).
   */
  manualStop(playerId, ctx, opts) {
    const p = this.players.get(playerId);
    if (!p || p.state === STATE.IDLE) {
      if (p) { p.levels.delete('manual'); this._cancelPending(p); }
      return { ok: false, reason: 'not_recording' };
    }
    const policy = this.getPolicy(playerId);
    const now = this.clock.now();
    const blocking = [...p.levels.keys()].filter((t) => t !== 'manual' && !p.suppressed.has(t))
      .concat([...p.holds.entries()].filter(([t, u]) => !t.startsWith(TAIL) && u > now).map(([t]) => t));
    if (!policy.allowManualStop && !(opts && opts.override) && blocking.length) {
      return { ok: false, reason: 'auto_trigger_active', trigger: blocking[0] };
    }
    if (policy.manualStopSuppresses) for (const t of p.levels.keys()) if (t !== 'manual') p.suppressed.add(t);
    p.levels.delete('manual');
    p.holds.clear();
    const reason = (ctx && ctx.reason) ? String(ctx.reason) : 'manual_stop';
    return { ok: true, action: 'stopped', session: this._stop(p, reason) };
  }

  /** Stop for an external reason (camera off, off duty, permission revoked…). Levels stay registered. */
  forceStop(playerId, reason) {
    const p = this.players.get(playerId);
    if (!p) return { ok: false, reason: 'not_recording' };
    this._cancelPending(p);
    if (p.state === STATE.IDLE) return { ok: false, reason: 'not_recording' };
    p.holds.clear();
    return { ok: true, action: 'stopped', session: this._stop(p, reason || 'forced') };
  }

  /**
   * Re-check whether recording should start (e.g. camera just powered on while a
   * callout is still attached). Picks the longest-running active trigger.
   */
  reevaluate(playerId) {
    const p = this.players.get(playerId);
    if (!p || p.state !== STATE.IDLE) return { ok: true, action: 'noop' };
    const now = this.clock.now();
    const levels = [...p.levels.entries()].filter(([t]) => !p.suppressed.has(t)).sort((a, b) => a[1].since - b[1].since);
    const holds = [...p.holds.entries()].filter(([t, u]) => !t.startsWith(TAIL) && u > now);
    const pick = levels.length ? levels[0][0] : (holds.length ? holds[0][0] : null);
    if (!pick) return { ok: true, action: 'noop' };
    const def = this.getTrigger(playerId, pick);
    if (!def || !def.enabled) return { ok: false, reason: 'trigger_disabled' };
    return this._tryStart(p, pick, def, (p.levels.get(pick) || {}).context || p.pulseContext.get(pick));
  }

  /** Player left: stop and forget. */
  remove(playerId) {
    const p = this.players.get(playerId);
    if (!p) return null;
    let session = null;
    if (p.state !== STATE.IDLE) { p.holds.clear(); session = this._stop(p, 'player_dropped'); }
    this._clearTimer(p, 'eval'); this._clearTimer(p, 'max'); this._cancelPending(p);
    this.players.delete(playerId);
    return session;
  }

  /** Clears a trigger from every player (e.g. its owning resource stopped). */
  clearTrigger(triggerId) {
    for (const p of this.players.values()) {
      if (p.levels.has(triggerId)) this.deactivate(p.id, triggerId, { reason: 'trigger_removed' });
      p.holds.delete(triggerId);
      p.suppressed.delete(triggerId);
      if (p.state !== STATE.IDLE) this._evaluate(p);
    }
  }

  getState(playerId) {
    const p = this.players.get(playerId);
    return p ? p.state : STATE.IDLE;
  }

  isRecording(playerId) {
    return this.getState(playerId) !== STATE.IDLE;
  }

  /** Public snapshot of the player's current session (or null). */
  snapshot(playerId) {
    const p = this.players.get(playerId);
    return p && p.session ? this._snapshot(p) : null;
  }

  activeTriggers(playerId) {
    const p = this.players.get(playerId);
    if (!p) return [];
    const now = this.clock.now();
    return [...p.levels.keys()].filter((t) => !p.suppressed.has(t))
      .concat([...p.holds.entries()].filter(([t, u]) => !t.startsWith(TAIL) && u > now).map(([t]) => t));
  }

  allSnapshots() {
    const out = [];
    for (const p of this.players.values()) if (p.session) out.push(this._snapshot(p));
    return out;
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  _player(playerId) {
    let p = this.players.get(playerId);
    if (!p) {
      p = {
        id: playerId, state: STATE.IDLE, session: null,
        levels: new Map(), holds: new Map(), pulseContext: new Map(), suppressed: new Set(),
        lastStopAt: 0, lastReason: null, timers: {}, pendingStart: null, policy: null,
      };
      this.players.set(playerId, p);
    }
    return p;
  }

  _hasActive(p) {
    const now = this.clock.now();
    if ([...p.levels.keys()].some((t) => !p.suppressed.has(t))) return true;
    return [...p.holds.entries()].some(([t, u]) => !t.startsWith(TAIL) && u > now);
  }

  _tryStart(p, triggerId, def, ctx) {
    if (p.suppressed.has(triggerId)) return { ok: true, action: 'suppressed' };
    const now = this.clock.now();
    const cooldown = (def.cooldownSeconds || 0) * 1000;
    if (triggerId !== 'manual' && cooldown > 0 && p.lastStopAt && now - p.lastStopAt < cooldown) {
      const wait = p.lastStopAt + cooldown - now;
      this._cancelPending(p);
      p.pendingStart = this.scheduler.set(() => { p.pendingStart = null; this.reevaluate(p.id); }, wait);
      this.onEvent('deferred', { v: 1, playerId: p.id, triggerId, retryInMs: wait });
      return { ok: true, action: 'deferred', retryInMs: wait };
    }
    const gate = this.canStart(p.id, triggerId, ctx || {});
    if (!gate || !gate.ok) {
      if (def.kind === 'pulse') p.holds.delete(triggerId);
      this.onEvent('rejected', { v: 1, playerId: p.id, triggerId, reason: (gate && gate.reason) || 'denied' });
      return { ok: false, reason: (gate && gate.reason) || 'denied' };
    }
    const session = this._start(p, triggerId, ctx, {});
    return { ok: true, action: 'started', sessionId: session.id };
  }

  _start(p, triggerId, ctx, opts) {
    const now = this.clock.now();
    this._cancelPending(p);
    const policy = this.getPolicy(p.id);
    p.policy = policy;
    p.state = STATE.RECORDING;
    p.lastReason = null;
    p.session = {
      id: this.newId(),
      startedAt: now,
      startTrigger: triggerId,
      startContext: sanitizeContext(ctx),
      triggers: [],
      segment: opts.segment || 1,
      continuationOf: opts.continuationOf || null,
      policy: { minDurationSeconds: policy.minDurationSeconds, maxDurationSeconds: policy.maxDurationSeconds },
    };
    // Everything already active contributes to this session.
    for (const [t, l] of p.levels) if (!p.suppressed.has(t)) this._addTrigger(p, t, l.context, l.since);
    for (const [t, u] of p.holds) if (!t.startsWith(TAIL) && u > now) this._addTrigger(p, t, p.pulseContext.get(t), now);
    if (!p.session.triggers.some((t) => t.id === triggerId) && triggerId !== 'continuation') this._addTrigger(p, triggerId, ctx, now);

    const maxMs = Math.max(60, policy.maxDurationSeconds) * 1000;
    this._clearTimer(p, 'max');
    p.timers.max = this.scheduler.set(() => { p.timers.max = null; this._rotate(p); }, maxMs);
    this.onEvent('started', this._snapshot(p));
    this._evaluate(p);
    return p.session;
  }

  _addTrigger(p, triggerId, ctx, at) {
    const def = this.getTrigger(p.id, triggerId) || { kind: 'pulse', label: triggerId };
    const entry = { id: triggerId, kind: def.kind, label: def.label, firstAt: at, lastAt: at, count: 1, endedAt: null, context: sanitizeContext(ctx) };
    p.session.triggers.push(entry);
    return entry;
  }

  /** Returns true when a new trigger joined (vs. an existing one bumping). */
  _join(p, triggerId, def, ctx) {
    const now = this.clock.now();
    const entry = p.session.triggers.find((t) => t.id === triggerId);
    if (entry) {
      entry.lastAt = now;
      entry.count += 1;
      entry.endedAt = null;
      if (ctx && Object.keys(ctx).length) entry.context = sanitizeContext(mergeContext(entry.context, ctx));
      return false;
    }
    this._addTrigger(p, triggerId, ctx, now);
    this.onEvent('updated', this._snapshot(p));
    return true;
  }

  _evaluate(p) {
    if (p.state === STATE.IDLE || !p.session) return;
    this._clearTimer(p, 'eval');
    const now = this.clock.now();

    let latestExpired = null;
    for (const [t, until] of [...p.holds.entries()]) {
      if (until <= now) {
        if (!latestExpired || until >= latestExpired.until) latestExpired = { t, until };
        p.holds.delete(t);
      }
    }
    if (latestExpired) {
      p.lastReason = latestExpired.t.startsWith(TAIL)
        ? (p.lastReason && p.lastReason.startsWith('trigger_ended:' + latestExpired.t.slice(TAIL.length)) ? p.lastReason : `trigger_ended:${latestExpired.t.slice(TAIL.length)}`)
        : `hold_expired:${latestExpired.t}`;
    }

    const levels = [...p.levels.keys()].filter((t) => !p.suppressed.has(t));
    const pulseHolds = [...p.holds.entries()].filter(([t]) => !t.startsWith(TAIL));
    const tails = [...p.holds.entries()].filter(([t]) => t.startsWith(TAIL));

    if (levels.length || pulseHolds.length) {
      if (p.state === STATE.STOPPING) {
        p.state = STATE.RECORDING;
        this.onEvent('resumed', this._snapshot(p));
      }
      if (!levels.length) {
        const next = Math.min(...pulseHolds.map(([, u]) => u));
        p.timers.eval = this.scheduler.set(() => { p.timers.eval = null; this._evaluate(p); }, Math.max(1, next - now));
      }
      return;
    }

    const minEnd = p.session.startedAt + (p.session.policy.minDurationSeconds || 0) * 1000;
    const tailEnd = tails.length ? Math.max(...tails.map(([, u]) => u)) : 0;
    const stopAt = Math.max(minEnd, tailEnd);
    if (stopAt > now) {
      const changed = p.state !== STATE.STOPPING || p.stopAt !== stopAt;
      p.state = STATE.STOPPING;
      p.stopAt = stopAt;
      if (!p.lastReason && tails.length) {
        const last = tails.sort((a, b) => b[1] - a[1])[0][0];
        p.lastReason = `trigger_ended:${last.slice(TAIL.length)}`;
      }
      if (changed) this.onEvent('stopping', Object.assign(this._snapshot(p), { stopAt, stopInMs: stopAt - now }));
      p.timers.eval = this.scheduler.set(() => { p.timers.eval = null; this._evaluate(p); }, Math.max(1, stopAt - now));
      return;
    }
    this._stop(p, p.lastReason || 'no_active_triggers');
  }

  _stop(p, reason, opts) {
    const now = this.clock.now();
    this._clearTimer(p, 'eval');
    this._clearTimer(p, 'max');
    const s = p.session;
    if (!s) return null;
    s.endedAt = now;
    s.stopReason = reason;
    const snap = this._snapshot(p);
    snap.state = STATE.IDLE;
    p.state = STATE.IDLE;
    p.session = null;
    p.stopAt = null;
    p.lastStopAt = now;
    p.lastReason = null;
    if (!(opts && opts.keepHolds)) { p.holds.clear(); p.pulseContext.clear(); }
    this.onEvent('stopped', snap);
    return snap;
  }

  /** Max duration reached: close this segment and continue in a linked one. */
  _rotate(p) {
    if (p.state === STATE.IDLE || !p.session) return;
    const prev = p.session;
    const stillActive = this._hasActive(p) || p.state === STATE.STOPPING;
    this._stop(p, 'max_duration', { keepHolds: true });
    if (!stillActive) return;
    this._start(p, 'continuation', prev.startContext, { continuationOf: prev.id, segment: prev.segment + 1 });
  }

  _cancelPending(p) {
    if (p.pendingStart) { this.scheduler.clear(p.pendingStart); p.pendingStart = null; }
  }

  _clearTimer(p, name) {
    if (p.timers[name]) { this.scheduler.clear(p.timers[name]); p.timers[name] = null; }
  }

  _snapshot(p) {
    const s = p.session;
    const now = this.clock.now();
    const end = s.endedAt || now;
    return {
      v: 1,
      sessionId: s.id,
      playerId: p.id,
      state: p.state,
      startedAt: s.startedAt,
      endedAt: s.endedAt || null,
      durationMs: end - s.startedAt,
      startTrigger: s.startTrigger,
      startContext: s.startContext,
      stopReason: s.stopReason || null,
      segment: s.segment,
      continuationOf: s.continuationOf,
      stopAt: p.state === STATE.STOPPING ? p.stopAt : null,
      activeTriggers: [...p.levels.keys()].filter((t) => !p.suppressed.has(t))
        .concat([...p.holds.entries()].filter(([t, u]) => !t.startsWith(TAIL) && u > now).map(([t]) => t)),
      triggers: s.triggers.map((t) => Object.assign({}, t)),
    };
  }
}

/** Shallow merge that ignores undefined values. */
function mergeContext(a, b) {
  const out = Object.assign({}, a || {});
  if (b) for (const k of Object.keys(b)) if (b[k] !== undefined && b[k] !== null) out[k] = b[k];
  return out;
}

/** Keeps context small and serialisable: primitives and one nested level. */
function sanitizeContext(ctx) {
  if (!ctx || typeof ctx !== 'object') return {};
  const out = {};
  let n = 0;
  for (const k of Object.keys(ctx)) {
    if (n++ >= 24) break;
    const v = ctx[k];
    if (v === null || v === undefined) continue;
    if (['string', 'number', 'boolean'].includes(typeof v)) out[k] = typeof v === 'string' ? v.slice(0, 200) : v;
    else if (typeof v === 'object' && !Array.isArray(v)) {
      const inner = {};
      let m = 0;
      for (const ik of Object.keys(v)) {
        if (m++ >= 16) break;
        const iv = v[ik];
        if (['string', 'number', 'boolean'].includes(typeof iv)) inner[ik] = typeof iv === 'string' ? iv.slice(0, 200) : iv;
      }
      out[k] = inner;
    }
  }
  return out;
}

module.exports = { SessionManager, STATE, sanitizeContext, mergeContext };
