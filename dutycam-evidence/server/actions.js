'use strict';
/**
 * Evidence platform actions. One function per UI action, all server-side
 * authorized. The game connection (net.js) calls `handle(src, action, data)`;
 * the player is identified by the connection, never by data they send.
 */

const fs = require('fs');
const { STATUS } = require('./store/records');
const { sanitizeText, randomCode, isPlainObject } = require('./lib/util');

const TAG_RE = /^[a-z0-9][a-z0-9_\- ]{0,23}$/;
const INCIDENT_RE = /^[A-Za-z0-9_\-#:.]{1,48}$/;
const MEDIA_SLICE = 512 * 1024;
const ACCESS_CACHE_MS = 3000;

class ActionError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}
const fail = (code, message) => { throw new ActionError(code, message); };

function createActions({ service, access, core, log, clock, fivem }) {
  const S = service;
  const cfg = S.config;
  const now = () => clock.now();
  const accessCache = new Map(); // src -> { at, who }
  const verifyJob = { running: false, done: 0, total: 0, problems: [], finishedAt: null, startedAt: null };

  function ownsAny(license) {
    if (!license) return false;
    for (const s of S.records.all()) if (s.officer.license === license && !s.deleted) return true;
    return false;
  }

  function who(src) {
    const c = accessCache.get(src);
    if (c && now() - c.at < ACCESS_CACHE_MS) return c.who;
    const license = fivem.license(src);
    const w = access.resolve(src, ownsAny(license));
    if (!w.license) w.license = license;
    accessCache.set(src, { at: now(), who: w });
    return w;
  }

  const need = (w, perm) => { if (!w.has(perm)) fail('forbidden', `Missing permission dutycam.evidence.${perm}`); };
  const actor = (w) => ({ type: 'player', src: w.src, name: w.name, license: w.license });

  async function item(w, id, opts) {
    if (typeof id !== 'string' || !S.records.has(id)) fail('not_found');
    const s = S.records.summary(id);
    if (!w.canView(s)) fail('not_found'); // do not reveal existence
    if (opts && opts.notDeleted && s.deleted) fail('deleted', 'Restore the item first');
    return S.records.get(id);
  }

  function thumbData(id) {
    try { return `data:image/jpeg;base64,${fs.readFileSync(S.paths.thumbFile(id)).toString('base64')}`; } catch (e) { return null; }
  }

  function publicSummary(s, w, withThumb) {
    const out = Object.assign({}, s);
    delete out.text; delete out.idText;
    out.officer = Object.assign({}, s.officer);
    out.mine = !!(w.license && s.officer.license === w.license);
    delete out.officer.license;
    if (withThumb && s.hasThumb) out.thumb = thumbData(s.id);
    return out;
  }

  function can(w, rec) {
    const live = !rec.deleted;
    const busy = rec.status === STATUS.RECORDING || rec.status === STATUS.PROCESSING;
    return {
      annotate: live && w.has('annotate'),
      edit: live && w.has('edit'),
      export: w.has('export'),
      shareChat: w.has('export') && cfg.Ui.allowSendToChat,
      flag: live && w.has('flag'),
      archive: live && !busy && w.has('archive'),
      delete: live && !busy && !rec.flags.legalHold && w.has('delete'),
      restore: !!rec.deleted && w.has('restore'),
      purge: !!rec.deleted && !rec.flags.legalHold && w.has('purge'),
      identifiers: w.has('identifiers'),
      audit: w.has('audit'),
    };
  }

  function recordView(rec, w) {
    const out = JSON.parse(JSON.stringify(rec));
    const mine = !!(w.license && rec.officer.license === w.license);
    if (!w.has('identifiers')) {
      delete out.officer.identifiers;
      delete out.officer.license;
    }
    if (out.capture) { delete out.capture.uploadSha256; }
    out.mine = mine;
    out.thumb = rec.thumb ? thumbData(rec.id) : null;
    out.can = can(w, rec);
    out.linked = S.records.sessionItems(rec.session.id).filter((x) => x !== rec.id && w.canView(S.records.summary(x)));
    return out;
  }

  function mediaInfo(rec, w) {
    if (rec.media && rec.media.externalUrl) return { kind: 'external', url: rec.media.externalUrl };
    if (!rec.media || !rec.media.file) return null;
    return {
      kind: 'file',
      size: rec.media.size,
      mime: rec.media.mime,
      durationMs: rec.media.durationMs,
      path: `/media/${rec.id}`,
      token: S.tokens.sign('media', rec.id, w.license, cfg.Transport.tokenSeconds),
      baseUrl: cfg.Transport.publicBaseUrl || null,
      gameFallback: true,
      // Transport.mode 'game' keeps all video, playback included, off the HTTP endpoint.
      http: cfg.Transport.mode !== 'game',
    };
  }

  function cleanTags(tags) {
    if (!Array.isArray(tags)) fail('bad_request');
    const out = [];
    for (const t of tags.slice(0, 12)) {
      const v = sanitizeText(t, 24).toLowerCase();
      if (TAG_RE.test(v) && !out.includes(v)) out.push(v);
    }
    return out;
  }

  const A = {};

  A.init = (w) => {
    if (!w.has('access')) fail('no_access');
    const deps = core.available() ? core.departments().map((d) => ({ id: d.id, name: d.name, abbreviation: d.abbreviation, color: d.color, serviceType: d.serviceType })) : [];
    return {
      v: 1,
      me: { name: w.name, perms: w.list(), departments: [...w.departments] },
      config: {
        communityName: cfg.General.communityName,
        pageSize: cfg.Ui.pageSize,
        dateFormat: cfg.Ui.dateFormat,
        timeFormat: cfg.Ui.timeFormat,
        classifications: cfg.Ui.classifications,
        allowSendToChat: cfg.Ui.allowSendToChat,
        requireDeleteReason: cfg.Access.requireDeleteReason,
        transportMode: cfg.Transport.mode,
        publicBaseUrl: cfg.Transport.publicBaseUrl || null,
        retention: { enabled: cfg.Retention.enabled, archiveAfterDays: cfg.Retention.archiveAfterDays, trashAfterDays: cfg.Retention.trashAfterDays, purgeTrashAfterDays: cfg.Retention.purgeTrashAfterDays },
      },
      departments: deps,
      serviceTypes: core.available() ? core.serviceTypes().map((s) => ({ id: s.id, label: s.label })) : [],
      triggers: core.available() ? core.triggers().map((t) => ({ id: t.id, label: t.label })) : [],
      coreAvailable: core.available(),
      strings: S.strings,
      serverTime: now(),
      serverTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    };
  };

  A.dashboard = (w) => {
    need(w, 'access');
    const visible = S.records.query({ view: 'all' }, (s) => w.canView(s), { license: w.license });
    const live = visible.filter((s) => !s.deleted);
    const dayStart = now() - 86400000;
    const byStatus = {};
    const byDept = {};
    for (const s of live) {
      byStatus[s.status] = (byStatus[s.status] || 0) + 1;
      const d = s.department ? s.department.abbreviation || s.department.id : '—';
      byDept[d] = (byDept[d] || 0) + 1;
    }
    const recordingNow = live.filter((s) => s.status === STATUS.RECORDING).length;
    const u = S.usage();
    const out = {
      total: live.length,
      today: live.filter((s) => s.startedAt >= dayStart).length,
      mine: live.filter((s) => w.license && s.officer.license === w.license).length,
      flagged: live.filter((s) => s.flags.flagged || s.flags.legalHold).length,
      recordingNow,
      byStatus,
      byDepartment: byDept,
      recent: live.slice(0, 6).map((s) => publicSummary(s, w, true)),
      needsAttention: live.filter((s) => s.status === STATUS.CAPTURE_FAILED || s.status === STATUS.UPLOAD_FAILED || s.status === STATUS.RECOVERED).slice(0, 5).map((s) => publicSummary(s, w, false)),
    };
    if (w.has('storage')) {
      const GB = 1024 * 1024 * 1024;
      out.storage = { used: u.total, quota: cfg.Storage.quotaGB * GB, warnAtPercent: cfg.Storage.warnAtPercent };
    }
    return out;
  };

  A.list = (w, d) => {
    need(w, 'access');
    const q = isPlainObject(d) ? d : {};
    const view = ['library', 'archive', 'trash', 'all'].includes(q.view) ? q.view : 'library';
    if (view === 'trash' && !(w.has('delete') || w.has('restore') || w.has('purge'))) fail('forbidden');
    const filter = {
      text: sanitizeText(q.text, 80), view,
      department: typeof q.department === 'string' ? q.department.slice(0, 32) : null,
      serviceType: typeof q.serviceType === 'string' ? q.serviceType.slice(0, 32) : null,
      status: Object.values(STATUS).includes(q.status) ? q.status : null,
      trigger: typeof q.trigger === 'string' ? q.trigger.slice(0, 64) : null,
      classification: typeof q.classification === 'string' ? q.classification.slice(0, 32) : null,
      tag: typeof q.tag === 'string' ? q.tag.slice(0, 24) : null,
      incident: typeof q.incident === 'string' ? q.incident.slice(0, 48) : null,
      flagged: !!q.flagged,
      mine: !!q.mine,
      from: Number(q.from) || null,
      to: Number(q.to) || null,
      sort: ['newest', 'oldest', 'longest', 'largest', 'officer'].includes(q.sort) ? q.sort : 'newest',
    };
    const all = S.records.query(filter, (s) => w.canView(s), { identifiers: w.has('identifiers'), license: w.license });
    const size = cfg.Ui.pageSize;
    const pages = Math.max(1, Math.ceil(all.length / size));
    const page = Math.min(pages, Math.max(1, Number(q.page) || 1));
    return {
      total: all.length, page, pages, pageSize: size,
      items: all.slice((page - 1) * size, page * size).map((s) => publicSummary(s, w, true)),
    };
  };

  A.get = async (w, d) => {
    need(w, 'access');
    const rec = await item(w, d && d.id);
    S.audit.append('evidence.viewed', actor(w), rec.id, {});
    return { item: recordView(rec, w), media: mediaInfo(rec, w) };
  };

  A.custody = async (w, d) => {
    need(w, 'access');
    const rec = await item(w, d && d.id);
    const entries = await S.audit.forEvidence(rec.id, 500);
    const showIds = w.has('identifiers');
    return {
      entries: entries.map((e) => ({
        seq: e.seq, at: e.at, action: e.action, detail: e.detail, hash: e.hash, prev: e.prev,
        actor: { type: e.actor.type, name: e.actor.name || null, license: showIds ? e.actor.license || null : undefined },
      })),
    };
  };

  A['media.token'] = async (w, d) => {
    need(w, 'access');
    const rec = await item(w, d && d.id);
    return { media: mediaInfo(rec, w) };
  };

  /** Media over the game connection (fallback when HTTP cannot be reached). */
  A['media.read'] = async (w, d) => {
    need(w, 'access');
    const rec = await item(w, d && d.id);
    if (!rec.media || !rec.media.file) fail('no_media');
    const offset = Math.max(0, Math.floor(Number(d.offset) || 0));
    if (offset >= rec.media.size) return { offset, size: rec.media.size, data: '' };
    const len = Math.min(MEDIA_SLICE, rec.media.size - offset);
    const fh = await fs.promises.open(S.paths.resolve(rec.media.file), 'r');
    try {
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, offset);
      if (offset === 0) S.audit.append('evidence.played', actor(w), rec.id, { transport: 'game' });
      return { offset, size: rec.media.size, data: buf.toString('base64') };
    } finally { await fh.close(); }
  };

  A['meta.update'] = async (w, d) => {
    need(w, 'access');
    need(w, 'edit');
    await item(w, d && d.id, { notDeleted: true });
    const changes = {};
    const rec = await S.records.update(d.id, (r) => {
      if (d.title !== undefined) { const v = sanitizeText(d.title, 120); if (v !== r.title) { changes.title = { from: r.title, to: v }; r.title = v; } }
      if (d.description !== undefined) {
        const v = String(d.description || '').replace(/[<>`]/g, '').slice(0, 4000);
        if (v !== r.description) { changes.description = { from: r.description, to: v }; r.description = v; }
      }
      if (d.classification !== undefined) {
        const ok = cfg.Ui.classifications.some((c) => c.id === d.classification);
        if (!ok) fail('bad_request', 'Unknown classification');
        if (d.classification !== r.classification) { changes.classification = { from: r.classification, to: d.classification }; r.classification = d.classification; }
      }
      if (d.incident !== undefined) {
        let inc = null;
        if (d.incident && d.incident.id) {
          const iid = sanitizeText(d.incident.id, 48);
          if (!INCIDENT_RE.test(iid)) fail('bad_request', 'Incident ids may use letters, digits and - _ # : .');
          inc = { id: iid, label: sanitizeText(d.incident.label, 96), source: 'manual' };
        }
        changes.incident = { from: r.incident ? r.incident.id : null, to: inc ? inc.id : null };
        r.incident = inc;
      }
      return Object.keys(changes).length > 0;
    });
    if (Object.keys(changes).length) S.audit.append('evidence.edited', actor(w), d.id, changes);
    return { item: recordView(rec, w) };
  };

  A['tags.set'] = async (w, d) => {
    need(w, 'access');
    need(w, 'annotate');
    await item(w, d && d.id, { notDeleted: true });
    const tags = cleanTags(d.tags);
    let from = [];
    const rec = await S.records.update(d.id, (r) => { from = r.tags; r.tags = tags; return JSON.stringify(from) !== JSON.stringify(tags); });
    if (JSON.stringify(from) !== JSON.stringify(tags)) S.audit.append('evidence.tagged', actor(w), d.id, { from, to: tags });
    return { item: recordView(rec, w) };
  };

  A['note.add'] = async (w, d) => {
    need(w, 'access');
    need(w, 'annotate');
    await item(w, d && d.id, { notDeleted: true });
    const text = String((d && d.text) || '').replace(/[<>`]/g, '').trim().slice(0, 2000);
    if (!text) fail('bad_request', 'Note is empty');
    const note = { id: `N${randomCode(7)}`, at: now(), by: { name: w.name, license: w.license }, text, editedAt: null };
    const rec = await S.records.update(d.id, (r) => { if (r.notes.length >= 200) fail('limit', 'Too many notes on this item'); r.notes.push(note); });
    S.audit.append('note.added', actor(w), d.id, { noteId: note.id, text });
    return { item: recordView(rec, w) };
  };

  A['note.edit'] = async (w, d) => {
    need(w, 'access');
    need(w, 'annotate');
    await item(w, d && d.id, { notDeleted: true });
    const text = String((d && d.text) || '').replace(/[<>`]/g, '').trim().slice(0, 2000);
    if (!text) fail('bad_request', 'Note is empty');
    let before = null;
    const rec = await S.records.update(d.id, (r) => {
      const n = r.notes.find((x) => x.id === d.noteId);
      if (!n) fail('not_found');
      if (n.by.license !== w.license && !w.has('admin')) fail('forbidden', 'You can only edit your own notes');
      before = n.text;
      n.text = text;
      n.editedAt = now();
    });
    S.audit.append('note.edited', actor(w), d.id, { noteId: d.noteId, from: before, to: text });
    return { item: recordView(rec, w) };
  };

  A['note.delete'] = async (w, d) => {
    need(w, 'access');
    need(w, 'annotate');
    await item(w, d && d.id, { notDeleted: true });
    let removed = null;
    const rec = await S.records.update(d.id, (r) => {
      const n = r.notes.find((x) => x.id === d.noteId);
      if (!n) fail('not_found');
      if (n.by.license !== w.license && !w.has('admin')) fail('forbidden', 'You can only delete your own notes');
      removed = n;
      r.notes = r.notes.filter((x) => x.id !== d.noteId);
    });
    S.audit.append('note.deleted', actor(w), d.id, { noteId: removed.id, text: removed.text, author: removed.by.name });
    return { item: recordView(rec, w) };
  };

  A['bookmark.add'] = async (w, d) => {
    need(w, 'access');
    need(w, 'annotate');
    const cur = await item(w, d && d.id, { notDeleted: true });
    const t = Math.max(0, Math.round(Number(d.t) || 0));
    const max = cur.media && cur.media.durationMs ? cur.media.durationMs : cur.durationMs;
    if (max && t > max + 1000) fail('bad_request', 'Bookmark is past the end of the video');
    const bm = { id: `B${randomCode(7)}`, t, label: sanitizeText(d.label, 80) || 'Bookmark', at: now(), by: { name: w.name, license: w.license } };
    const rec = await S.records.update(d.id, (r) => {
      if (r.bookmarks.length >= 100) fail('limit', 'Too many bookmarks on this item');
      r.bookmarks.push(bm);
      r.bookmarks.sort((a, b) => a.t - b.t);
    });
    S.audit.append('bookmark.added', actor(w), d.id, { bookmarkId: bm.id, t: bm.t, label: bm.label });
    return { item: recordView(rec, w) };
  };

  A['bookmark.delete'] = async (w, d) => {
    need(w, 'access');
    need(w, 'annotate');
    await item(w, d && d.id, { notDeleted: true });
    let removed = null;
    const rec = await S.records.update(d.id, (r) => {
      const b = r.bookmarks.find((x) => x.id === d.bookmarkId);
      if (!b) fail('not_found');
      if (b.by.license !== w.license && !w.has('admin')) fail('forbidden', 'You can only remove your own bookmarks');
      removed = b;
      r.bookmarks = r.bookmarks.filter((x) => x.id !== d.bookmarkId);
    });
    S.audit.append('bookmark.deleted', actor(w), d.id, { bookmarkId: removed.id, t: removed.t, label: removed.label });
    return { item: recordView(rec, w) };
  };

  A['flag.set'] = async (w, d) => {
    need(w, 'access');
    need(w, 'flag');
    await item(w, d && d.id, { notDeleted: true });
    const reason = sanitizeText(d.reason, 200);
    const changes = {};
    const rec = await S.records.update(d.id, (r) => {
      if (d.flagged !== undefined && !!d.flagged !== r.flags.flagged) { changes.flagged = !!d.flagged; r.flags.flagged = !!d.flagged; }
      if (d.legalHold !== undefined && !!d.legalHold !== r.flags.legalHold) { changes.legalHold = !!d.legalHold; r.flags.legalHold = !!d.legalHold; }
      return Object.keys(changes).length > 0;
    });
    if (Object.keys(changes).length) S.audit.append('evidence.flags', actor(w), d.id, Object.assign({ reason }, changes));
    return { item: recordView(rec, w) };
  };

  A['archive.set'] = async (w, d) => {
    need(w, 'access');
    need(w, 'archive');
    const cur = await item(w, d && d.id, { notDeleted: true });
    if (cur.status === STATUS.RECORDING || cur.status === STATUS.PROCESSING) fail('busy', 'Still recording or processing');
    await S.setArchived(d.id, !!d.archived, actor(w), 'manual');
    return { item: recordView(await S.records.get(d.id), w) };
  };

  A.trash = async (w, d) => {
    need(w, 'access');
    need(w, 'delete');
    const cur = await item(w, d && d.id, { notDeleted: true });
    if (cur.flags.legalHold) fail('legal_hold', 'Items on legal hold cannot be deleted');
    if (cur.status === STATUS.RECORDING || cur.status === STATUS.PROCESSING) fail('busy', 'Still recording or processing');
    const reason = sanitizeText(d.reason, 200);
    if (cfg.Access.requireDeleteReason && !reason) fail('reason_required', 'A reason is required');
    await S.trash(d.id, actor(w), reason);
    return { item: recordView(await S.records.get(d.id), w) };
  };

  A.restore = async (w, d) => {
    need(w, 'access');
    need(w, 'restore');
    await item(w, d && d.id);
    await S.restore(d.id, actor(w));
    return { item: recordView(await S.records.get(d.id), w) };
  };

  A.purge = async (w, d) => {
    need(w, 'access');
    need(w, 'purge');
    const cur = await item(w, d && d.id);
    if (!cur.deleted) fail('not_in_trash', 'Move the item to trash first');
    if (cur.flags.legalHold) fail('legal_hold', 'Items on legal hold cannot be purged');
    if (d.confirm !== cur.id) fail('confirm_required', 'Type the evidence ID to confirm');
    const reason = sanitizeText(d.reason, 200);
    if (cfg.Access.requireDeleteReason && !reason) fail('reason_required', 'A reason is required');
    await S.purge(cur.id, actor(w), reason);
    return { purged: cur.id };
  };

  function summaryText(rec) {
    const dur = Math.round((rec.durationMs || 0) / 1000);
    const parts = [
      `Evidence ${rec.id}`,
      rec.department ? rec.department.abbreviation || rec.department.name : null,
      [rec.officer.name, rec.officer.callsign ? `(${rec.officer.callsign})` : ''].filter(Boolean).join(' '),
      new Date(rec.startedAt).toISOString().replace('T', ' ').slice(0, 16) + ' UTC',
      `${Math.floor(dur / 60)}m ${dur % 60}s`,
      rec.session.startLabel || rec.session.startTrigger,
      rec.incident ? `Incident ${rec.incident.id}` : null,
      rec.media && rec.media.sha256 ? `SHA-256 ${rec.media.sha256.slice(0, 16)}…` : null,
    ];
    return parts.filter(Boolean).join(' · ');
  }

  A.share = async (w, d) => {
    need(w, 'access');
    need(w, 'export');
    const rec = await item(w, d && d.id);
    const text = summaryText(rec);
    const mode = d.mode === 'chat' ? 'chat' : 'summary';
    if (mode === 'chat') {
      if (!cfg.Ui.allowSendToChat) fail('forbidden', 'Sharing to chat is disabled');
      S.net.send(w.src, 'dutycam:evidence:chat', { v: 1, text });
    }
    S.audit.append('evidence.shared', actor(w), rec.id, { mode });
    return { text };
  };

  A.incidents = (w, d) => {
    need(w, 'access');
    const text = sanitizeText(d && d.text, 60).toLowerCase();
    const groups = new Map();
    for (const s of S.records.query({ view: 'all' }, (x) => w.canView(x) && !x.deleted && !!x.incident, { license: w.license })) {
      const k = s.incident.id;
      if (text && !(`${k} ${s.incident.label}`.toLowerCase().includes(text))) continue;
      const g = groups.get(k) || { id: k, label: s.incident.label, items: 0, officers: new Set(), first: s.startedAt, last: s.startedAt, departments: new Set() };
      g.items++;
      g.officers.add(s.officer.name || s.officer.unitId);
      if (s.department) g.departments.add(s.department.abbreviation || s.department.id);
      g.first = Math.min(g.first, s.startedAt);
      g.last = Math.max(g.last, s.startedAt);
      if (!g.label && s.incident.label) g.label = s.incident.label;
      groups.set(k, g);
    }
    return {
      incidents: [...groups.values()].sort((a, b) => b.last - a.last).slice(0, 200)
        .map((g) => Object.assign({}, g, { officers: [...g.officers], departments: [...g.departments] })),
    };
  };

  A.audit = async (w, d) => {
    need(w, 'access');
    need(w, 'audit');
    const q = isPlainObject(d) ? d : {};
    const entries = await S.audit.query({
      action: typeof q.action === 'string' ? q.action.slice(0, 40) : null,
      actor: sanitizeText(q.actor, 60).toLowerCase() || null,
      evidenceId: typeof q.evidenceId === 'string' ? q.evidenceId.slice(0, 32) : null,
      from: Number(q.from) || null, to: Number(q.to) || null,
    }, 300);
    const showIds = w.has('identifiers');
    return { entries: entries.map((e) => Object.assign({}, e, { actor: { type: e.actor.type, name: e.actor.name || null, license: showIds ? e.actor.license || null : undefined } })), head: S.audit.seq };
  };

  A.storage = (w) => {
    need(w, 'access');
    need(w, 'storage');
    const GB = 1024 * 1024 * 1024;
    const all = S.records.all();
    const u = S.usage();
    const byDept = {};
    const byOfficer = new Map();
    const byStatus = {};
    let trash = { count: 0, size: 0 };
    let archived = { count: 0, size: 0 };
    let oldest = null;
    for (const s of all) {
      const k = s.department ? s.department.abbreviation || s.department.id : '—';
      byDept[k] = byDept[k] || { count: 0, size: 0 };
      byDept[k].count++; byDept[k].size += s.size;
      const o = byOfficer.get(s.officer.license || s.officer.name) || { name: s.officer.name || s.officer.unitId || '—', count: 0, size: 0 };
      o.count++; o.size += s.size;
      byOfficer.set(s.officer.license || s.officer.name, o);
      byStatus[s.status] = (byStatus[s.status] || 0) + 1;
      if (s.deleted) { trash.count++; trash.size += s.size; }
      if (s.archived) { archived.count++; archived.size += s.size; }
      if (oldest === null || s.startedAt < oldest) oldest = s.startedAt;
    }
    let disk = null;
    if (typeof fs.statfsSync === 'function') {
      try { const st = fs.statfsSync(S.paths.root); disk = { free: st.bavail * st.bsize, total: st.blocks * st.bsize }; } catch (e) { disk = null; }
    }
    return {
      used: u.total, items: all.length,
      quota: cfg.Storage.quotaGB * GB, officerQuota: cfg.Storage.officerQuotaGB * GB, warnAtPercent: cfg.Storage.warnAtPercent,
      maxFileSize: cfg.Storage.maxFileSizeMB * 1024 * 1024,
      byDepartment: byDept, byStatus,
      topOfficers: [...byOfficer.values()].sort((a, b) => b.size - a.size).slice(0, 10),
      trash, archived, oldest, disk,
      uploads: S.uploads.list().map((x) => ({ id: x.id, bytes: x.bytes, chunks: x.next, transport: x.transport, since: x.startedAt })),
      retention: cfg.Retention,
      audit: { entries: S.audit.seq },
      root: w.has('admin') ? S.paths.root : null,
    };
  };

  A.verify = async (w, d) => {
    need(w, 'access');
    need(w, 'audit');
    const scope = d && d.scope;
    if (scope === 'audit') {
      await S.audit.flush();
      const r = await S.audit.verify();
      S.audit.append('integrity.audit', actor(w), null, { ok: r.ok, entries: r.entries, problem: r.problem });
      return r;
    }
    if (scope === 'item') {
      const rec = await item(w, d.id);
      if (!rec.media || !rec.media.file) return { ok: null, reason: 'no_media' };
      const { hashFile } = require('./store/webm');
      let actual = null;
      try { actual = await hashFile(S.paths.resolve(rec.media.file)); } catch (e) { actual = null; }
      const ok = actual === rec.media.sha256;
      S.audit.append('integrity.item', actor(w), rec.id, { ok, expected: rec.media.sha256, actual });
      return { ok, expected: rec.media.sha256, actual, missing: actual === null };
    }
    if (scope === 'media') {
      if (!verifyJob.running) runVerifyAll(actor(w));
      return { job: verifyStatus() };
    }
    if (scope === 'status') return { job: verifyStatus() };
    fail('bad_request');
    return null;
  };

  function verifyStatus() {
    return { running: verifyJob.running, done: verifyJob.done, total: verifyJob.total, problems: verifyJob.problems.slice(0, 50), startedAt: verifyJob.startedAt, finishedAt: verifyJob.finishedAt };
  }

  async function runVerifyAll(by) {
    const { hashFile } = require('./store/webm');
    const items = S.records.all().filter((s) => s.hasVideo);
    Object.assign(verifyJob, { running: true, done: 0, total: items.length, problems: [], startedAt: now(), finishedAt: null });
    for (const s of items) {
      try {
        const rec = await S.records.get(s.id);
        let actual = null;
        try { actual = await hashFile(S.paths.resolve(rec.media.file)); } catch (e) { actual = null; }
        if (actual !== rec.media.sha256) verifyJob.problems.push({ id: s.id, reason: actual === null ? 'missing' : 'hash_mismatch' });
      } catch (e) { verifyJob.problems.push({ id: s.id, reason: 'unreadable' }); }
      verifyJob.done++;
    }
    verifyJob.running = false;
    verifyJob.finishedAt = now();
    S.audit.append('integrity.media', by, null, { checked: verifyJob.total, problems: verifyJob.problems.length });
  }

  /** Entry point used by net.js. Returns { ok, result } or { ok:false, error, message }. */
  async function handle(src, action, data) {
    const fn = Object.prototype.hasOwnProperty.call(A, action) ? A[action] : null;
    if (!fn) return { ok: false, error: 'unknown_action' };
    try {
      const w = who(Number(src));
      return { ok: true, result: await fn(w, isPlainObject(data) ? data : {}) };
    } catch (e) {
      if (e instanceof ActionError) {
        const r = { ok: false, error: e.code, message: e.message === e.code ? null : e.message };
        // A refused init still needs the UI text to explain itself.
        if (action === 'init') r.strings = S.strings;
        return r;
      }
      log.error(`Action ${action} by ${src} failed: ${e && e.stack ? e.stack : e}`);
      return { ok: false, error: 'server_error' };
    }
  }

  return { handle, actions: A, who, summaryText, invalidate: (src) => accessCache.delete(Number(src)), ActionError };
}

module.exports = { createActions, ActionError };
