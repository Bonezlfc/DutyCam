'use strict';
/**
 * Evidence metadata store.
 *
 * One JSON file per evidence item (atomic writes, serialized per item) and a
 * compact in-memory index of summaries for listing and search. Full records
 * are read from disk on demand and kept in a small LRU cache.
 */

const fs = require('fs');
const path = require('path');
const { writeJsonAtomic, isEvidenceId } = require('./paths');

const CACHE_SIZE = 200;

/** Status values (see docs/EVIDENCE-GUIDE.md). */
const STATUS = Object.freeze({
  RECORDING: 'recording',
  PROCESSING: 'processing',
  AVAILABLE: 'available',
  RECOVERED: 'recovered',
  CAPTURE_FAILED: 'capture_failed',
  UPLOAD_FAILED: 'upload_failed',
  METADATA_ONLY: 'metadata_only',
  IMPORTED: 'imported',
});
const HAS_VIDEO = new Set([STATUS.AVAILABLE, STATUS.RECOVERED]);

/**
 * Record format version. When the format changes: bump this, add
 * UPGRADES[old] that turns a version-`old` record into version old+1, and add
 * a test. Records are upgraded as they load and written back once.
 */
const RECORD_VERSION = 1;
const UPGRADES = Object.freeze({});

/**
 * @returns {{ rec: object|null, upgraded: boolean, newer: boolean }}
 * `newer` = written by a newer DutyCam: left untouched and not loaded, so an
 * older install can never rewrite it in a format it does not understand.
 */
function upgradeRecord(rec, upgrades = UPGRADES, target = RECORD_VERSION) {
  let v = Number.isInteger(rec.v) && rec.v > 0 ? rec.v : 1; // records always carried v = 1 so far
  if (v > target) return { rec: null, upgraded: false, newer: true };
  let upgraded = false;
  while (v < target) {
    const step = upgrades[v];
    if (!step) throw new Error(`no upgrade from record version ${v}`);
    rec = step(rec);
    if (!rec || rec.v !== v + 1) throw new Error(`record upgrade ${v} → ${v + 1} did not produce version ${v + 1}`);
    v = rec.v;
    upgraded = true;
  }
  return { rec, upgraded, newer: false };
}

function lc(v) { return v === null || v === undefined ? '' : String(v).toLowerCase(); }

/** Summary kept in memory for every item. */
function summarize(r) {
  const o = r.officer || {};
  const ids = o.identifiers || {};
  const dept = r.department || null;
  const triggers = ((r.session && r.session.triggers) || []).map((t) => t.id);
  return {
    id: r.id,
    status: r.status,
    statusReason: r.statusReason || null,
    createdAt: r.createdAt,
    startedAt: r.startedAt,
    endedAt: r.endedAt || null,
    durationMs: r.durationMs || 0,
    title: r.title || '',
    classification: r.classification || 'uncategorized',
    officer: { name: o.name || '', callsign: o.callsign || '', unitId: o.unitId || '', badge: o.badge || '', cameraId: o.cameraId || '', license: o.license || null },
    department: dept ? { id: dept.id, name: dept.name, abbreviation: dept.abbreviation, color: dept.color } : null,
    serviceType: r.serviceType ? { id: r.serviceType.id, label: r.serviceType.label } : null,
    incident: r.incident ? { id: r.incident.id, label: r.incident.label || '' } : null,
    startTrigger: r.session ? r.session.startTrigger : null,
    startLabel: r.session ? r.session.startLabel || null : null,
    stopReason: r.session ? r.session.stopReason || null : null,
    triggers,
    sessionId: r.session ? r.session.id : null,
    segment: r.session ? r.session.segment || 1 : 1,
    tags: (r.tags || []).slice(),
    flags: { flagged: !!(r.flags && r.flags.flagged), legalHold: !!(r.flags && r.flags.legalHold) },
    archived: !!r.archived,
    archivedAt: r.archivedAt || null,
    deleted: r.deleted ? { at: r.deleted.at, by: r.deleted.by ? r.deleted.by.name : null, reason: r.deleted.reason || '' } : null,
    size: r.media ? r.media.size || 0 : 0,
    hasVideo: HAS_VIDEO.has(r.status) && !!(r.media && r.media.file),
    external: !!(r.media && r.media.externalUrl),
    hasThumb: !!r.thumb,
    notes: (r.notes || []).length,
    bookmarks: (r.bookmarks || []).length,
    location: r.location ? { street: r.location.street || '', zone: r.location.zone || '' } : null,
    // Search text: everything a viewer may search for. Identifiers are kept separately.
    text: [r.id, r.title, r.description, o.name, o.callsign, o.unitId, o.badge, o.cameraId, o.playerName,
      dept && dept.abbreviation, dept && dept.name, r.serviceType && r.serviceType.label,
      r.incident && r.incident.id, r.incident && r.incident.label, r.integrations && r.integrations.ers && r.integrations.ers.calloutId,
      r.location && r.location.street, r.location && r.location.zone, ...(r.tags || []), ...triggers].map(lc).join(' \u0001 '),
    idText: [o.license, ids.license2, ids.discord, ids.fivem, ids.steam, ids.xbl, ids.live].map(lc).join(' '),
  };
}

class RecordStore {
  /** @param {{paths:object, log:object}} o */
  constructor(o) {
    this.paths = o.paths;
    this.log = o.log;
    this.index = new Map();      // id -> summary
    this.bySession = new Map();  // sessionId -> [ids]
    this.cache = new Map();      // id -> full record (LRU)
    this.writes = new Map();     // id -> Promise chain
    this.locks = new Map();      // id -> tail of the update() queue
  }

  _remember(rec) {
    this.cache.delete(rec.id);
    this.cache.set(rec.id, rec);
    if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value);
  }

  _indexRecord(rec) {
    const prev = this.index.get(rec.id);
    const s = summarize(rec);
    this.index.set(rec.id, s);
    if (s.sessionId && (!prev || prev.sessionId !== s.sessionId)) {
      const list = this.bySession.get(s.sessionId) || [];
      if (!list.includes(rec.id)) list.push(rec.id);
      this.bySession.set(s.sessionId, list);
    }
    return s;
  }

  /** Loads every record from disk. Returns { count, failed, ms }. */
  async load() {
    const t0 = Date.now();
    let files = [];
    try { files = (await fs.promises.readdir(this.paths.records)).filter((f) => f.endsWith('.json')); } catch (e) { files = []; }
    let failed = 0;
    let newer = 0;
    const toWrite = [];
    const BATCH = 64;
    for (let i = 0; i < files.length; i += BATCH) {
      await Promise.all(files.slice(i, i + BATCH).map(async (f) => {
        const id = f.slice(0, -5);
        if (!isEvidenceId(id)) return;
        try {
          const raw = JSON.parse(await fs.promises.readFile(path.join(this.paths.records, f), 'utf8'));
          if (!raw || typeof raw !== 'object' || raw.id !== id) { failed++; return; }
          const u = upgradeRecord(raw);
          if (u.newer) { newer++; return; }
          this._indexRecord(u.rec);
          if (u.upgraded) toWrite.push(u.rec);
        } catch (e) {
          failed++;
          this.log.error(`Evidence record ${f} could not be read: ${e.message}`);
        }
      }));
    }
    if (newer) this.log.warn(`${newer} evidence record(s) were written by a newer DutyCam version and were not loaded (left untouched). Update dutycam-evidence to see them.`);
    for (const rec of toWrite) await writeJsonAtomic(this.paths.recordFile(rec.id), rec);
    if (toWrite.length) this.log.info(`Upgraded ${toWrite.length} evidence record(s) to format version ${RECORD_VERSION}`);
    return { count: this.index.size, failed, newer, upgraded: toWrite.length, ms: Date.now() - t0 };
  }

  has(id) { return this.index.has(id); }
  summary(id) { return this.index.get(id) || null; }
  all() { return [...this.index.values()]; }
  sessionItems(sessionId) { return (this.bySession.get(sessionId) || []).filter((id) => this.index.has(id)); }

  /** Full record (cloned so callers cannot mutate the cache by accident). */
  async get(id) {
    if (!this.index.has(id)) return null;
    let rec = this.cache.get(id);
    if (!rec) {
      rec = JSON.parse(await fs.promises.readFile(this.paths.recordFile(id), 'utf8'));
      this._remember(rec);
    }
    return JSON.parse(JSON.stringify(rec));
  }

  /** Creates or replaces a record; resolves once it is on disk. */
  save(rec) {
    rec.updatedAt = Date.now();
    const snapshot = JSON.parse(JSON.stringify(rec));
    this._remember(snapshot);
    this._indexRecord(snapshot);
    const prev = this.writes.get(rec.id) || Promise.resolve();
    const next = prev.catch(() => {}).then(() => writeJsonAtomic(this.paths.recordFile(rec.id), snapshot));
    this.writes.set(rec.id, next);
    next.then(() => { if (this.writes.get(rec.id) === next) this.writes.delete(rec.id); }, (e) => {
      this.log.error(`Saving evidence ${rec.id} failed: ${e.message}`);
      if (this.writes.get(rec.id) === next) this.writes.delete(rec.id);
    });
    return next;
  }

  /** Loads, mutates and saves a record. `fn` may return false to skip saving. */
  /**
   * Read-modify-write, serialized per item: concurrent updates of the same
   * record run one after another, so none overwrites another's change.
   * `fn` may return false to skip saving (nothing changed) or throw to abort.
   */
  async update(id, fn) {
    const prev = this.locks.get(id) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const tail = prev.then(() => mine);
    this.locks.set(id, tail);
    await prev;
    try {
      const rec = await this.get(id);
      if (!rec) return null;
      if ((await fn(rec)) === false) return rec;
      await this.save(rec);
      return rec;
    } finally {
      release();
      if (this.locks.get(id) === tail) this.locks.delete(id);
    }
  }

  /** Removes the record file and its index entry (permanent purge). */
  async remove(id) {
    await (this.writes.get(id) || Promise.resolve()).catch(() => {});
    const s = this.index.get(id);
    this.index.delete(id);
    this.cache.delete(id);
    if (s && s.sessionId) {
      const list = (this.bySession.get(s.sessionId) || []).filter((x) => x !== id);
      if (list.length) this.bySession.set(s.sessionId, list); else this.bySession.delete(s.sessionId);
    }
    await fs.promises.unlink(this.paths.recordFile(id)).catch(() => {});
  }

  async flush() { await Promise.all([...this.writes.values()].map((p) => p.catch(() => {}))); }

  /**
   * Filters summaries.
   * @param {object} q  { text, view:'library'|'archive'|'trash'|'all', department, serviceType, status, trigger,
   *                      classification, tag, officer, from, to, flagged, incident, sort, mine }
   * @param {(s:object) => boolean} visible  access filter
   * @param {{identifiers:boolean, license:string|null}} ctx
   */
  query(q, visible, ctx) {
    const f = q || {};
    const words = lc(f.text).split(/\s+/).filter(Boolean).slice(0, 8);
    const view = f.view || 'library';
    const out = [];
    for (const s of this.index.values()) {
      if (view === 'trash' ? !s.deleted : s.deleted) continue;
      if (view === 'library' && s.archived) continue;
      if (view === 'archive' && !s.archived) continue;
      if (f.department && (!s.department || s.department.id !== f.department)) continue;
      if (f.serviceType && (!s.serviceType || s.serviceType.id !== f.serviceType)) continue;
      if (f.status && s.status !== f.status) continue;
      if (f.trigger && !s.triggers.includes(f.trigger) && s.startTrigger !== f.trigger) continue;
      if (f.classification && s.classification !== f.classification) continue;
      if (f.tag && !s.tags.includes(f.tag)) continue;
      if (f.incident && (!s.incident || s.incident.id !== f.incident)) continue;
      if (f.flagged && !s.flags.flagged && !s.flags.legalHold) continue;
      if (f.from && s.startedAt < f.from) continue;
      if (f.to && s.startedAt > f.to) continue;
      if (f.mine && (!ctx || !ctx.license || s.officer.license !== ctx.license)) continue;
      if (words.length) {
        const hay = s.text + (ctx && ctx.identifiers ? ' ' + s.idText : '');
        if (!words.every((w) => hay.includes(w))) continue;
      }
      if (visible && !visible(s)) continue;
      out.push(s);
    }
    const sort = f.sort || 'newest';
    const cmp = {
      newest: (a, b) => b.startedAt - a.startedAt,
      oldest: (a, b) => a.startedAt - b.startedAt,
      longest: (a, b) => b.durationMs - a.durationMs || b.startedAt - a.startedAt,
      largest: (a, b) => b.size - a.size || b.startedAt - a.startedAt,
      officer: (a, b) => a.officer.name.localeCompare(b.officer.name) || b.startedAt - a.startedAt,
    }[sort] || ((a, b) => b.startedAt - a.startedAt);
    return out.sort(cmp);
  }
}

module.exports = { RecordStore, STATUS, HAS_VIDEO, summarize, upgradeRecord, RECORD_VERSION };
