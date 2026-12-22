'use strict';
/**
 * Import from the legacy bonez-bodycam_evidence resource.
 *
 * Input: the JSON written by migration/legacy_export.lua inside the legacy
 * resource (its KVP and, if it used oxmysql, its bodycam_evidence table).
 * Output: metadata records with status "imported". Legacy video lived on
 * Fivemanage; those links are kept as external links (nothing is downloaded
 * and no hash exists for them). Re-running the import skips clips that were
 * already imported.
 */

const { STATUS, RECORD_VERSION } = require('./store/records');
const { sanitizeText } = require('./lib/util');

const TRIGGERS = { CALLOUT: 'ers_callout', TRACKING: 'ers_tracking', WEAPON_FIRED: 'weapon_discharge', MANUAL: 'manual' };
const LABELS = { ers_callout: 'ERS callout', ers_tracking: 'Tracking unit', weapon_discharge: 'Weapon discharge', manual: 'Manual' };

const toMs = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n; // legacy stored os.time() seconds
};

function mapClip(clip, newId, now) {
  const trigger = TRIGGERS[String(clip.trigger || clip.triggerType || '').toUpperCase()] || 'manual';
  const started = toMs(clip.startTime) || now;
  const ended = toMs(clip.endTime);
  // Legacy stored duration as whole seconds (os.time() difference).
  const durationMs = Number(clip.duration) > 0 ? Math.round(Number(clip.duration) * 1000) : ended ? Math.max(0, ended - started) : 0;
  const url = typeof clip.fivemanageUrl === 'string' && /^https:\/\/[^\s"'<>]{4,490}$/.test(clip.fivemanageUrl) ? clip.fivemanageUrl : null;
  const unit = sanitizeText(clip.unitId, 120);
  const ids = {};
  const m = /^(license|license2|discord|fivem|steam):(.+)$/.exec(unit);
  if (m) ids[m[1]] = unit;
  const service = sanitizeText(clip.serviceType, 50);
  return {
    v: RECORD_VERSION,
    id: newId(started),
    status: STATUS.IMPORTED,
    statusReason: url ? 'legacy_external_video' : 'legacy_no_video',
    createdAt: now,
    startedAt: started,
    endedAt: ended || (durationMs ? started + durationMs : started),
    durationMs,
    session: {
      id: `legacy-${sanitizeText(clip.clipId, 40)}`, startTrigger: trigger, startLabel: LABELS[trigger], startContext: {},
      stopReason: null, segment: 1, continuationOf: null,
      triggers: [{ id: trigger, label: LABELS[trigger], firstAt: started, lastAt: started, count: 1 }],
      resumedAfterRestart: false,
    },
    officer: {
      name: sanitizeText(clip.playerName, 64), callsign: sanitizeText(clip.callsign, 32), badge: '',
      unitId: m ? '' : unit.slice(0, 32), cameraId: '', playerName: sanitizeText(clip.playerName, 64),
      license: ids.license || null, identifiers: ids,
    },
    playerId: null,
    department: null,
    serviceType: service ? { id: service.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 32), label: service } : null,
    duty: null, profile: null, incident: null, integrations: { ers: null, nightshifts: null }, location: null,
    capture: { mode: url ? 'external' : 'metadata', state: 'done', warnings: [], legacyUploadStatus: sanitizeText(clip.uploadStatus, 20) },
    media: url ? { externalUrl: url, provider: 'fivemanage', providerId: sanitizeText(clip.fivemanageId, 100) || null } : null,
    thumb: false, title: '', description: '', classification: 'uncategorized', tags: ['legacy'], notes: [], bookmarks: [],
    flags: { flagged: false, legalHold: false }, archived: false, archivedAt: null, deleted: null,
    links: { previous: null, next: null },
    legacy: { clipId: sanitizeText(clip.clipId, 40), totalFrames: Number(clip.totalFrames) || null, from: sanitizeText(clip._from, 10) || null },
  };
}

/**
 * @param {object} o  { text (JSON), service, kv:{getJson,setJson}, actor }
 * @returns {Promise<{ok:boolean, imported:number, skipped:number, invalid:number, error?:string}>}
 */
async function importLegacy({ text, service, kv, actor }) {
  let data;
  try { data = JSON.parse(text); } catch (e) { return { ok: false, error: 'The export file is not valid JSON' }; }
  const clips = Array.isArray(data) ? data : data && Array.isArray(data.clips) ? data.clips : null;
  if (!clips) return { ok: false, error: 'The export file has no clip list' };
  const done = kv.getJson('migration:legacy') || {};
  const out = { ok: true, imported: 0, skipped: 0, invalid: 0 };
  const now = service.clock.now();
  for (const clip of clips) {
    if (!clip || typeof clip !== 'object' || !clip.clipId || !/^[A-Za-z0-9\-_]{1,40}$/.test(String(clip.clipId))) { out.invalid++; continue; }
    if (done[clip.clipId]) { out.skipped++; continue; }
    const rec = mapClip(clip, (at) => service.newId(at), now);
    await service.records.save(rec);
    service.audit.append('evidence.imported', actor, rec.id, { legacyClipId: rec.legacy.clipId, external: !!rec.media });
    done[clip.clipId] = rec.id;
    out.imported++;
  }
  kv.setJson('migration:legacy', done);
  return out;
}

module.exports = { importLegacy, mapClip, TRIGGERS };
