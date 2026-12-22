'use strict';
/**
 * TriggerRegistry — built-in, admin-defined (config) and API-registered
 * triggers, resolved per player with department overrides and player opt-outs.
 */

const { BUILTIN_TRIGGERS } = require('../config/schema');

const EXT_ID_RE = /^[a-z][a-z0-9_]{0,31}$/;

class TriggerRegistry {
  /**
   * @param {object} o
   * @param {object} o.config normalised config
   * @param {(pid:number) => object|null} o.getDepartment department of the player (or null)
   * @param {(pid:number) => object} o.getStoredPrefs raw stored preferences of the player
   */
  constructor(o) {
    this.config = o.config;
    this.getDepartment = o.getDepartment;
    this.getStoredPrefs = o.getStoredPrefs;
    this.defs = new Map();
    this.owners = new Map();
    for (const [id, def] of Object.entries(o.config.Triggers)) {
      this.defs.set(id, Object.assign({ id, source: 'builtin', clientReportable: BUILTIN_TRIGGERS[id].clientReportable }, def));
    }
    for (const c of o.config.CustomTriggers) {
      const clientReportable = c.listen.some((l) => l.side === 'client');
      this.defs.set(c.id, Object.assign({ source: 'config', clientReportable }, c));
    }
  }

  /**
   * Registers a trigger from another resource. The id is namespaced as
   * "<resource>:<name>" so resources can never collide with each other.
   */
  register(resource, spec) {
    if (!spec || typeof spec !== 'object') return { ok: false, error: 'spec must be a table' };
    const name = String(spec.id || spec.name || '');
    if (!EXT_ID_RE.test(name)) return { ok: false, error: 'id must match ^[a-z][a-z0-9_]{0,31}$' };
    const kind = spec.kind === 'level' ? 'level' : 'pulse';
    const id = `${resource}:${name}`;
    const num = (v, d, max) => (typeof v === 'number' && v >= 0 && v <= max ? Math.floor(v) : d);
    const def = {
      id, source: 'api', resource, kind,
      label: String(spec.label || name).slice(0, 40),
      enabled: spec.enabled !== false,
      holdSeconds: num(spec.holdSeconds, 30, 3600),
      stopDelaySeconds: num(spec.stopDelaySeconds, 0, 3600),
      cooldownSeconds: num(spec.cooldownSeconds, 0, 3600),
      autoActivateCamera: spec.autoActivateCamera !== false,
      playerCanDisable: !!spec.playerCanDisable,
      // Clients may only report API triggers if the owning resource opts in.
      clientReportable: !!spec.clientReportable,
      listen: [],
    };
    this.defs.set(id, def);
    if (!this.owners.has(resource)) this.owners.set(resource, new Set());
    this.owners.get(resource).add(id);
    return { ok: true, id };
  }

  unregister(id) {
    const def = this.defs.get(id);
    if (!def || def.source !== 'api') return false;
    this.defs.delete(id);
    const set = this.owners.get(def.resource);
    if (set) set.delete(id);
    return true;
  }

  /** Removes every trigger owned by a resource; returns removed ids. */
  unregisterResource(resource) {
    const ids = [...(this.owners.get(resource) || [])];
    for (const id of ids) this.defs.delete(id);
    this.owners.delete(resource);
    return ids;
  }

  has(id) { return this.defs.has(id); }

  base(id) { return this.defs.get(id) || null; }

  /** Effective definition for one player (department overrides + opt-out). */
  get(pid, id) {
    const base = this.defs.get(id);
    if (!base) return null;
    const def = Object.assign({}, base);
    const dept = this.getDepartment ? this.getDepartment(pid) : null;
    const override = dept && dept.recording && dept.recording.triggers && dept.recording.triggers[id];
    if (override) for (const k of ['enabled', 'holdSeconds', 'stopDelaySeconds', 'cooldownSeconds', 'autoActivateCamera']) {
      if (override[k] !== undefined) def[k] = override[k];
    }
    if (id !== 'manual' && !this.config.Recording.autoTriggersEnabled) def.enabled = false;
    if (def.playerCanDisable) {
      const prefs = this.getStoredPrefs ? this.getStoredPrefs(pid) : null;
      if (prefs && prefs.triggers && prefs.triggers[id] === false) def.enabled = false;
    }
    return def;
  }

  /** Effective enabled map for a player's client detectors. */
  clientFlags(pid) {
    const out = {};
    for (const id of this.defs.keys()) {
      const d = this.get(pid, id);
      if (d && d.clientReportable) out[id] = !!d.enabled;
    }
    return out;
  }

  /** Public list (API + settings UI). */
  list(pid) {
    return [...this.defs.keys()].map((id) => {
      const d = pid !== undefined ? this.get(pid, id) : this.defs.get(id);
      return {
        id, label: d.label, kind: d.kind, enabled: d.enabled, source: d.source,
        playerCanDisable: !!d.playerCanDisable, holdSeconds: d.holdSeconds, stopDelaySeconds: d.stopDelaySeconds,
      };
    });
  }

  /** Custom triggers that clients must listen for. */
  clientListeners() {
    const out = [];
    for (const d of this.defs.values()) {
      for (const l of d.listen || []) if (l.side === 'client') out.push({ trigger: d.id, event: l.event, action: l.action });
    }
    return out;
  }

  serverListeners() {
    const out = [];
    for (const d of this.defs.values()) {
      for (const l of d.listen || []) if (l.side === 'server') out.push({ trigger: d.id, event: l.event, action: l.action, playerArg: l.playerArg });
    }
    return out;
  }
}

module.exports = { TriggerRegistry };
