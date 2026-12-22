'use strict';
/**
 * JSON values on top of FiveM server KVP. Writes use the NoSync variant and
 * are flushed in batches (at most once per flushDelayMs) to avoid disk churn.
 */

class KvStore {
  /**
   * @param {object} o
   * @param {(k:string) => string|undefined} o.get       GetResourceKvpString
   * @param {(k:string, v:string) => void} o.set        SetResourceKvpNoSync
   * @param {(k:string) => void} o.del                  DeleteResourceKvpNoSync
   * @param {() => void} o.flush                        FlushResourceKvp
   * @param {(prefix:string) => string[]} [o.keys]      enumerate keys by prefix
   * @param {string} [o.prefix]
   * @param {number} [o.flushDelayMs]
   * @param {object} [o.log]
   */
  constructor(o) {
    this.o = o;
    this.prefix = o.prefix || 'dc:';
    this.flushDelayMs = o.flushDelayMs || 2000;
    this.flushTimer = null;
  }

  getJson(key, fallback) {
    let raw;
    try { raw = this.o.get(this.prefix + key); } catch (e) { raw = undefined; }
    if (raw === undefined || raw === null || raw === '') return fallback;
    try { return JSON.parse(raw); } catch (e) {
      if (this.o.log) this.o.log.warn(`Corrupt stored value for "${key}" ignored`);
      return fallback;
    }
  }

  setJson(key, value) {
    try { this.o.set(this.prefix + key, JSON.stringify(value)); } catch (e) {
      if (this.o.log) this.o.log.error(`Failed to store "${key}": ${e.message}`);
      return;
    }
    this._schedule();
  }

  delete(key) {
    try { this.o.del(this.prefix + key); } catch (e) { /* ignore */ }
    this._schedule();
  }

  keys(prefix) {
    if (!this.o.keys) return [];
    return this.o.keys(this.prefix + prefix).map((k) => k.slice(this.prefix.length));
  }

  flushNow() {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    try { this.o.flush(); } catch (e) { /* ignore */ }
  }

  _schedule() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => { this.flushTimer = null; try { this.o.flush(); } catch (e) { /* ignore */ } }, this.flushDelayMs);
  }
}

module.exports = { KvStore };
