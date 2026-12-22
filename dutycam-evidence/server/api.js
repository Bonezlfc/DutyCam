'use strict';
/**
 * Public server exports of dutycam-evidence (API version 1). See docs/API.md.
 *
 * Read-only on purpose: other resources may look evidence up and search it,
 * but changing, archiving or deleting evidence only happens in the platform,
 * where it is permission-checked and written to the audit log.
 *
 * Results are summaries without player identifiers. Exports never throw:
 * bad input returns null / [] / false.
 */

/* global GetInvokingResource */

const API_VERSION = 1;
const QUERY_KEYS = ['text', 'view', 'department', 'serviceType', 'status', 'trigger', 'classification', 'tag', 'incident', 'flagged', 'from', 'to', 'sort'];
const VIEWS = new Set(['library', 'archive', 'trash', 'all']);

function publicItem(s) {
  if (!s) return null;
  const out = JSON.parse(JSON.stringify(s));
  delete out.text;
  delete out.idText;
  if (out.officer) delete out.officer.license;
  return out;
}

/** Keeps only known query fields with the right types. */
function cleanQuery(q) {
  const src = q && typeof q === 'object' ? q : {};
  const out = {};
  for (const k of QUERY_KEYS) {
    const v = src[k];
    if (v === undefined || v === null) continue;
    if (k === 'flagged') out[k] = !!v;
    else if (k === 'from' || k === 'to') { if (Number.isFinite(Number(v))) out[k] = Number(v); } else if (typeof v === 'string' && v.length <= 120) out[k] = v;
  }
  if (out.view && !VIEWS.has(out.view)) delete out.view;
  return out;
}

/**
 * @param {object} o
 * @param {object} o.records   RecordStore
 * @param {() => boolean} o.isReady
 * @param {object} o.log
 */
function registerExports({ records, isReady, log }) {
  const invoker = () => {
    try { return GetInvokingResource() || 'unknown'; } catch (e) { return 'unknown'; }
  };
  const safe = (name, fn, fallback) => {
    global.exports(name, (...args) => {
      try { return fn(...args); } catch (e) {
        log.error(`Export ${name} failed (called by ${invoker()}): ${e && e.stack ? e.stack : e}`);
        return fallback;
      }
    });
  };

  safe('GetApiVersion', () => API_VERSION, API_VERSION);
  safe('IsReady', () => !!isReady(), false);
  safe('GetEvidence', (id) => (typeof id === 'string' && records.has(id) ? publicItem(records.summary(id)) : null), null);
  safe('GetEvidenceForSession', (sessionId) => (typeof sessionId === 'string'
    ? records.sessionItems(sessionId).map((id) => publicItem(records.summary(id)))
    : []), []);
  safe('FindEvidence', (query, limit) => {
    const n = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 25;
    return records.query(cleanQuery(query), null, { identifiers: false, license: null }).slice(0, n).map(publicItem);
  }, []);

  return { API_VERSION };
}

module.exports = { registerExports, API_VERSION, cleanQuery };
