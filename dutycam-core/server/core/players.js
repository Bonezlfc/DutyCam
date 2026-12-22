'use strict';
/**
 * PlayerRegistry — runtime state per connected player plus the small amount
 * of persistent data DutyCam keeps (officer profile + preferences), stored in
 * server KVP keyed by the player's Rockstar licence. IP addresses are never
 * stored.
 */

const crypto = require('crypto');

const ID_TYPES = ['license', 'license2', 'fivem', 'discord', 'steam', 'xbl', 'live'];

function keyFor(license) {
  // Hash so raw identifiers never appear in KVP key names.
  return 'player:' + crypto.createHash('sha256').update(String(license)).digest('hex').slice(0, 32);
}

class PlayerRegistry {
  /**
   * @param {object} o
   * @param {object} o.fivem   native adapter (identifiers, name)
   * @param {object} o.kv      KvStore
   * @param {object} o.log
   */
  constructor(o) {
    this.fivem = o.fivem;
    this.kv = o.kv;
    this.log = o.log;
    this.players = new Map();
  }

  get(src) { return this.players.get(Number(src)) || null; }

  has(src) { return this.players.has(Number(src)); }

  all() { return [...this.players.values()]; }

  /** Creates (or returns) the runtime entry for a connected player. */
  ensure(src) {
    src = Number(src);
    let p = this.players.get(src);
    if (p) return p;
    const identifiers = this.readIdentifiers(src);
    const license = identifiers.license || identifiers.license2 || identifiers.fivem || `temp:${src}`;
    const stored = this.kv.getJson(keyFor(license), null) || { v: 1, profile: {}, prefs: {} };
    p = {
      src,
      license,
      identifiers,
      fivemName: this.fivem.getPlayerName(src) || `Player ${src}`,
      stored,
      duty: { sources: { dutycam: null, ers: null, nightshifts: null, api: null }, onDuty: false, departmentId: null, source: null, since: 0 },
      camera: { active: false, since: 0, reason: null },
      integrations: { ers: {}, nightshifts: {} },
      grants: new Set(),
      incident: null,
      ready: false,
      joinedAt: Date.now(),
    };
    this.players.set(src, p);
    return p;
  }

  remove(src) {
    const p = this.players.get(Number(src));
    this.players.delete(Number(src));
    return p || null;
  }

  readIdentifiers(src) {
    const out = {};
    let list = [];
    try { list = this.fivem.getPlayerIdentifiers(src) || []; } catch (e) { list = []; }
    for (const id of list) {
      const i = String(id).indexOf(':');
      if (i <= 0) continue;
      const type = id.slice(0, i);
      if (ID_TYPES.includes(type) && !out[type]) out[type] = id;
    }
    return out;
  }

  save(p) {
    if (!p || String(p.license).startsWith('temp:')) return;
    this.kv.setJson(keyFor(p.license), p.stored);
  }

  findByLicense(license) {
    for (const p of this.players.values()) if (p.license === license) return p;
    return null;
  }
}

module.exports = { PlayerRegistry, keyFor, ID_TYPES };
