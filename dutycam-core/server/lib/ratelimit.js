'use strict';
/**
 * Token-bucket rate limiter keyed by an arbitrary string (e.g. "12:trigger").
 * Buckets refill continuously; idle buckets are pruned.
 */

class RateLimiter {
  /**
   * @param {{now?: () => number}} [opts]
   */
  constructor(opts) {
    this.now = (opts && opts.now) || Date.now;
    this.buckets = new Map();
    this.rules = new Map();
    this.violations = new Map();
  }

  /** Defines a rule: `capacity` tokens, refilled at `perSecond`. */
  define(name, capacity, perSecond) {
    this.rules.set(name, { capacity, perSecond });
    return this;
  }

  /**
   * Consumes one token. Returns true when allowed.
   * @param {string} rule  rule name passed to define()
   * @param {string|number} key  usually the player server id
   */
  take(rule, key, cost) {
    const r = this.rules.get(rule);
    if (!r) throw new Error(`Unknown rate-limit rule "${rule}"`);
    const id = `${rule}:${key}`;
    const t = this.now();
    let b = this.buckets.get(id);
    if (!b) {
      b = { tokens: r.capacity, at: t };
      this.buckets.set(id, b);
    }
    const elapsed = Math.max(0, t - b.at) / 1000;
    b.tokens = Math.min(r.capacity, b.tokens + elapsed * r.perSecond);
    b.at = t;
    const c = cost || 1;
    if (b.tokens >= c) {
      b.tokens -= c;
      return true;
    }
    this.violations.set(String(key), (this.violations.get(String(key)) || 0) + 1);
    return false;
  }

  /** Number of rejected calls recorded for a key (for abuse reporting). */
  violationsOf(key) {
    return this.violations.get(String(key)) || 0;
  }

  /** Forget everything about a key (player disconnected). */
  forget(key) {
    const suffix = `:${key}`;
    for (const id of this.buckets.keys()) if (id.endsWith(suffix)) this.buckets.delete(id);
    this.violations.delete(String(key));
  }

  /** Drop buckets that have been full for a while. */
  prune(maxIdleMs) {
    const t = this.now();
    for (const [id, b] of this.buckets) if (t - b.at > (maxIdleMs || 600000)) this.buckets.delete(id);
  }
}

module.exports = { RateLimiter };
