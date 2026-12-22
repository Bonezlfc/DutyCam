'use strict';
/**
 * Append-only, hash-chained audit log (chain of custody).
 *
 * Every entry stores the hash of the previous entry; its own hash is
 * SHA-256(prev + canonical JSON of the entry). Editing, removing or
 * re-ordering any line breaks the chain from that point, which `verify()`
 * reports. This is roleplay-grade tamper evidence: someone with write access
 * to the server could rebuild the whole chain, so it is not forensic proof.
 *
 * Files are split by month (audit-YYYY-MM.jsonl); the chain continues across
 * files. Writes are serialized through one queue.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GENESIS = '0'.repeat(64);

/** JSON with object keys sorted at every level, so the hash never depends on key order. */
function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
}

function canonical(entry) {
  const { hash, ...rest } = entry; // eslint-disable-line no-unused-vars
  return stable(rest);
}

function hashEntry(entry) {
  return crypto.createHash('sha256').update(entry.prev + canonical(entry)).digest('hex');
}

function monthOf(ts) {
  const d = new Date(ts);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

class AuditLog {
  /** @param {{dir:string, clock?:{now:()=>number}, log?:object}} o */
  constructor(o) {
    this.dir = o.dir;
    this.clock = o.clock || { now: Date.now };
    this.log = o.log;
    this.seq = 0;
    this.prev = GENESIS;
    this.queue = Promise.resolve();
    this.recent = []; // last entries kept in memory for the dashboard
  }

  files() {
    try {
      return fs.readdirSync(this.dir).filter((f) => /^audit-\d{4}-\d{2}\.jsonl$/.test(f)).sort();
    } catch (e) { return []; }
  }

  /** Reads the tail of the newest file to continue the chain. */
  load() {
    const files = this.files();
    for (let i = files.length - 1; i >= 0; i--) {
      const p = path.join(this.dir, files[i]);
      const size = fs.statSync(p).size;
      if (!size) continue;
      const len = Math.min(size, 256 * 1024);
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(p, 'r');
      try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
      const lines = buf.toString('utf8').split('\n').filter((l) => l.trim());
      for (let j = lines.length - 1; j >= 0; j--) {
        try {
          const e = JSON.parse(lines[j]);
          if (typeof e.seq === 'number' && typeof e.hash === 'string') {
            this.seq = e.seq;
            this.prev = e.hash;
            this.recent = lines.slice(Math.max(0, j - 49), j + 1).map((l) => { try { return JSON.parse(l); } catch (err) { return null; } }).filter(Boolean);
            return { seq: this.seq };
          }
        } catch (err) { /* partial last line after a crash: skip it */ }
      }
    }
    return { seq: 0 };
  }

  /**
   * Appends an entry. Resolves with the stored entry.
   * @param {string} action   e.g. 'evidence.created'
   * @param {object|null} actor  { type:'player'|'system'|'console'|'resource', name, license, src }
   * @param {string|null} evidenceId
   * @param {object} [detail]
   */
  append(action, actor, evidenceId, detail) {
    const entry = {
      seq: ++this.seq,
      at: this.clock.now(),
      action,
      actor: actor || { type: 'system' },
      evidenceId: evidenceId || null,
      detail: detail || {},
      prev: this.prev,
    };
    entry.hash = hashEntry(entry);
    this.prev = entry.hash;
    this.recent.push(entry);
    if (this.recent.length > 50) this.recent.shift();
    const line = JSON.stringify(entry) + '\n';
    const file = path.join(this.dir, `audit-${monthOf(entry.at)}.jsonl`);
    this.queue = this.queue.then(() => fs.promises.appendFile(file, line)).catch((e) => {
      if (this.log) this.log.error(`Audit write failed (${action} #${entry.seq}): ${e.message}`);
    });
    return entry;
  }

  flush() { return this.queue; }

  /** Streams every entry in order; `fn` may return false to stop. */
  async each(fn) {
    for (const f of this.files()) {
      const text = await fs.promises.readFile(path.join(this.dir, f), 'utf8');
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let e;
        try { e = JSON.parse(line); } catch (err) { if ((await fn(null, line, f)) === false) return; continue; }
        if ((await fn(e, line, f)) === false) return;
      }
    }
  }

  /** Recomputes the whole chain. */
  async verify() {
    let prev = GENESIS;
    let expected = 1;
    let count = 0;
    let problem = null;
    await this.each((e, line, file) => {
      if (!e) { problem = { seq: expected, file, reason: 'unreadable line' }; return false; }
      if (e.seq !== expected) { problem = { seq: e.seq, file, reason: `sequence gap: expected #${expected}` }; return false; }
      if (e.prev !== prev) { problem = { seq: e.seq, file, reason: 'previous-hash mismatch (an earlier entry was changed or removed)' }; return false; }
      if (hashEntry(e) !== e.hash) { problem = { seq: e.seq, file, reason: 'entry hash mismatch (this entry was changed)' }; return false; }
      prev = e.hash;
      expected++;
      count++;
      return true;
    });
    return { ok: !problem, entries: count, problem };
  }

  /** Entries for one evidence item (chain of custody), oldest first. */
  async forEvidence(id, limit) {
    const out = [];
    await this.each((e) => { if (e && e.evidenceId === id) out.push(e); return true; });
    return limit ? out.slice(-limit) : out;
  }

  /** Newest entries matching a filter (global audit view). */
  async query(filter, limit) {
    const f = filter || {};
    const out = [];
    await this.each((e) => {
      if (!e) return true;
      if (f.action && !e.action.startsWith(f.action)) return true;
      if (f.evidenceId && e.evidenceId !== f.evidenceId) return true;
      if (f.actor && !(`${e.actor.name || ''} ${e.actor.license || ''}`.toLowerCase().includes(f.actor))) return true;
      if (f.from && e.at < f.from) return true;
      if (f.to && e.at > f.to) return true;
      out.push(e);
      if (out.length > (limit || 200) * 4) out.splice(0, out.length - (limit || 200));
      return true;
    });
    return out.slice(-(limit || 200)).reverse();
  }
}

module.exports = { AuditLog, hashEntry, GENESIS };
