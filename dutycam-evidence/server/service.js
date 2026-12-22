'use strict';
/**
 * EvidenceService — turns dutycam-core recording sessions into evidence.
 *
 *   session started  → record (status recording) → capture:start to the client
 *   chunks arrive    → UploadManager (HTTP or game connection)
 *   session stopped  → capture:stop → client completes → finalize → available
 *   no completion    → finalize what arrived → recovered
 *   capture problem  → capture_failed with the reason (no fake footage)
 *
 * Every state change is written to the hash-chained audit log.
 */

const fs = require('fs');
const { STATUS, RECORD_VERSION } = require('./store/records');
const { randomCode, sanitizeText, isPlainObject } = require('./lib/util');

const CAPTURE_FATAL = new Set(['no_game_view', 'black_frames', 'recorder_unsupported', 'recorder_error', 'nui_unavailable', 'capture_disabled_client']);
const LOCATION_KEYS = ['street', 'crossing', 'zone', 'postal'];
const SYSTEM = Object.freeze({ type: 'system', name: 'DutyCam' });

function dateKey(ts) {
  const d = new Date(ts);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
}

function cleanIdentifiers(ids) {
  const out = {};
  if (!isPlainObject(ids)) return out;
  for (const k of ['license', 'license2', 'fivem', 'discord', 'steam', 'xbl', 'live']) {
    if (typeof ids[k] === 'string') out[k] = ids[k].slice(0, 80);
  }
  return out;
}

class EvidenceService {
  /**
   * @param {object} o  { config, strings, paths, records, audit, uploads, tokens, core, net, fivem, log, clock, scheduler, emitPublic }
   */
  constructor(o) {
    Object.assign(this, {
      config: o.config, strings: o.strings || {}, paths: o.paths, records: o.records, audit: o.audit,
      uploads: o.uploads, tokens: o.tokens, core: o.core, net: o.net, fivem: o.fivem, log: o.log,
      clock: o.clock || { now: Date.now },
      scheduler: o.scheduler || { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) },
      emitPublic: o.emitPublic || (() => {}),
    });
    this.captures = new Map();          // evidenceId -> capture state
    this.activeBySession = new Map();   // sessionId -> evidenceId
    this.activeBySrc = new Map();       // src -> evidenceId
    this.pendingSaves = new Map();      // evidenceId -> timer (debounced session updates)
    this.retentionTimer = null;
    this.stopping = false;
  }

  t(key, vars) {
    const s = this.strings[key] || key;
    return String(s).replace(/\{([a-zA-Z0-9_]+)\}/g, (m, k) => (vars && vars[k] !== undefined ? String(vars[k]) : ''));
  }

  notify(src, key, vars, type) {
    if (!src || !this.fivem.exists(src)) return;
    const text = this.t(key, vars);
    if (!this.core.notify(src, text, type || 'info')) this.net.send(src, 'dutycam:evidence:notify', { v: 1, text, type: type || 'info' });
  }

  newId(at) {
    const prefix = `${this.config.General.idPrefix}-${dateKey(at || this.clock.now())}-`;
    for (let i = 0; i < 20; i++) {
      const id = prefix + randomCode(6);
      if (!this.records.has(id)) return id;
    }
    throw new Error('could not allocate a unique evidence id');
  }

  // ── Storage usage ────────────────────────────────────────────────────────

  usage() {
    let total = 0;
    const byOfficer = new Map();
    for (const s of this.records.all()) {
      total += s.size;
      if (s.officer.license) byOfficer.set(s.officer.license, (byOfficer.get(s.officer.license) || 0) + s.size);
    }
    for (const u of this.uploads.list()) {
      total += u.bytes;
      if (u.owner.license) byOfficer.set(u.owner.license, (byOfficer.get(u.owner.license) || 0) + u.bytes);
    }
    return { total, byOfficer };
  }

  quotaProblem(license) {
    const S = this.config.Storage;
    const GB = 1024 * 1024 * 1024;
    const u = this.usage();
    if (S.quotaGB > 0 && u.total >= S.quotaGB * GB) return 'storage_quota_exceeded';
    if (S.officerQuotaGB > 0 && license && (u.byOfficer.get(license) || 0) >= S.officerQuotaGB * GB) return 'officer_quota_exceeded';
    return null;
  }

  // ── Records from sessions ───────────────────────────────────────────────

  buildRecord(payload, opts) {
    const s = payload.session;
    const c = payload.context || {};
    const identity = c.identity || {};
    const id = this.newId(s.startedAt);
    const integ = c.integrations || {};
    return {
      v: RECORD_VERSION,
      id,
      status: STATUS.RECORDING,
      statusReason: null,
      createdAt: this.clock.now(),
      startedAt: s.startedAt,
      endedAt: null,
      durationMs: 0,
      session: {
        id: s.sessionId,
        startTrigger: s.startTrigger,
        startLabel: this.core.triggerLabel(s.startTrigger),
        startContext: s.startContext || {},
        stopReason: null,
        segment: s.segment || 1,
        continuationOf: s.continuationOf || null,
        triggers: (s.triggers || []).map((t) => Object.assign({ label: this.core.triggerLabel(t.id) }, t)),
        resumedAfterRestart: !!(opts && opts.resumed),
      },
      officer: {
        name: identity.name || c.playerName || '',
        callsign: identity.callsign || '',
        badge: identity.badge || '',
        unitId: identity.unitId || '',
        cameraId: identity.cameraId || '',
        playerName: c.playerName || '',
        license: c.license || null,
        identifiers: cleanIdentifiers(c.identifiers),
      },
      playerId: payload.playerId,
      department: identity.department || null,
      serviceType: identity.serviceType || null,
      duty: c.duty ? { onDuty: !!c.duty.onDuty, departmentId: c.duty.departmentId || null, source: c.duty.source || null } : null,
      profile: c.profile || null,
      incident: c.incident ? { id: c.incident.id, label: c.incident.label || '', source: c.incident.source || null } : null,
      integrations: {
        ers: integ.ers ? { onShift: !!integ.ers.onShift, serviceType: integ.ers.serviceType || null, calloutId: integ.ers.callout ? integ.ers.callout.id || null : null, callout: integ.ers.callout || null } : null,
        nightshifts: integ.nightshifts || null,
      },
      location: null,
      capture: { mode: 'video', state: 'requested', requestedAt: this.clock.now(), transport: null, warnings: [] },
      media: null,
      thumb: false,
      title: '',
      description: '',
      classification: 'uncategorized',
      tags: [],
      notes: [],
      bookmarks: [],
      flags: { flagged: false, legalHold: false },
      archived: false,
      archivedAt: null,
      deleted: null,
      links: { previous: null, next: null },
    };
  }

  captureMode(rec) {
    if (!this.config.Capture.enabled) return { mode: 'metadata', reason: 'capture_disabled' };
    const dept = rec.department && rec.department.id;
    if (dept && this.config.Capture.departmentModes[dept] === 'metadata') return { mode: 'metadata', reason: 'department_metadata_only' };
    const quota = this.quotaProblem(rec.officer.license);
    if (quota) return { mode: 'metadata', reason: quota };
    return { mode: 'video', reason: null };
  }

  /** Links this item to the previous item of the same session / previous segment. */
  async linkPrevious(rec) {
    let prevId = null;
    const same = this.records.sessionItems(rec.session.id);
    if (same.length) prevId = same[same.length - 1];
    else if (rec.session.continuationOf) {
      const prev = this.records.sessionItems(rec.session.continuationOf);
      if (prev.length) prevId = prev[prev.length - 1];
    }
    if (!prevId || prevId === rec.id) return;
    rec.links.previous = prevId;
    await this.records.update(prevId, (p) => { p.links = p.links || {}; p.links.next = rec.id; });
  }

  async onSessionStarted(payload, opts) {
    if (this.stopping || !payload || !payload.session || !payload.session.sessionId) return null;
    const sid = payload.session.sessionId;
    if (this.activeBySession.has(sid)) return this.activeBySession.get(sid);
    const src = Number(payload.playerId);
    const rec = this.buildRecord(payload, opts);
    const mode = this.captureMode(rec);
    rec.capture.mode = mode.mode;
    if (mode.reason) rec.capture.warnings.push(mode.reason);
    await this.linkPrevious(rec);

    const cap = {
      id: rec.id, src, sessionId: sid, license: rec.officer.license, mode: mode.mode, reason: mode.reason,
      state: mode.mode === 'video' ? 'starting' : 'metadata', clientStarted: false, completed: null,
      failed: null, finalizing: false, timers: {}, startedAt: this.clock.now(),
    };
    this.captures.set(rec.id, cap);
    this.activeBySession.set(sid, rec.id);
    this.activeBySrc.set(src, rec.id);
    await this.records.save(rec);
    this.audit.append('evidence.created', SYSTEM, rec.id, {
      sessionId: sid, trigger: rec.session.startTrigger, officer: rec.officer.name, unitId: rec.officer.unitId,
      department: rec.department ? rec.department.id : null, mode: mode.mode, reason: mode.reason, resumed: !!(opts && opts.resumed),
    });
    this.emitPublic('dutycam:v1:evidence:created', { v: 1, id: rec.id, playerId: src, sessionId: sid, mode: mode.mode });

    if (mode.mode === 'video' && this.fivem.exists(src)) {
      this.uploads.begin(rec.id, { src, license: rec.officer.license });
      this.sendCaptureStart(src, rec);
      cap.timers.start = this.scheduler.set(() => this.onStartTimeout(rec.id), 20000);
    } else if (mode.mode === 'metadata' && (mode.reason === 'storage_quota_exceeded' || mode.reason === 'officer_quota_exceeded')) {
      this.notify(src, 'ev_quota', null, 'warning');
      this.log.warn(`Evidence ${rec.id}: ${mode.reason} — saving details only`);
    }
    return rec.id;
  }

  sendCaptureStart(src, rec) {
    const C = this.config.Capture;
    const T = this.config.Transport;
    this.net.send(src, 'dutycam:evidence:capture', {
      v: 1,
      op: 'start',
      id: rec.id,
      sessionId: rec.session.id,
      startedAt: rec.startedAt,
      serverTime: this.clock.now(),
      settings: {
        width: C.width, height: C.height, fps: C.fps, bitrate: C.bitrateKbps * 1000, codecs: C.codecs,
        crop: C.crop, burnIn: C.burnInOverlay, chunkMs: C.chunkSeconds * 1000, keyframeMs: C.keyframeSeconds * 1000,
        blackFrameCheck: C.blackFrameCheck, blackFrameMs: C.blackFrameSeconds * 1000, thumbnail: C.thumbnail,
        maxBytes: this.config.Storage.maxFileSizeMB * 1024 * 1024,
      },
      transport: {
        mode: T.mode,
        baseUrl: T.publicBaseUrl || null,
        uploadPath: `/upload/${rec.id}`,
        token: this.tokens.sign('up', rec.id, rec.officer.license, Math.max(T.tokenSeconds, 3 * 3600)),
      },
    });
  }

  onStartTimeout(id) {
    const cap = this.captures.get(id);
    if (!cap || cap.clientStarted || cap.finalizing) return;
    const up = this.uploads.get(id);
    if (up && up.bytes > 0) return;
    cap.failed = { code: 'client_no_response', message: 'The game client did not start capturing within 20 seconds.' };
    this.log.warn(`Evidence ${id}: client ${cap.src} did not start capturing`);
    this.records.update(id, (r) => { r.capture.state = 'failed'; r.capture.warnings.push('client_no_response'); });
  }

  onSessionUpdated(payload) {
    if (!payload || !payload.session) return;
    const id = this.activeBySession.get(payload.session.sessionId);
    if (!id) return;
    if (this.pendingSaves.has(id)) return;
    this.pendingSaves.set(id, this.scheduler.set(() => {
      this.pendingSaves.delete(id);
      this.applySession(id, payload).catch((e) => this.log.error(`Updating ${id} failed: ${e.message}`));
    }, 1500));
  }

  async applySession(id, payload, final) {
    const s = payload.session;
    const c = payload.context;
    return this.records.update(id, (r) => {
      r.session.triggers = (s.triggers || []).map((t) => Object.assign({ label: this.core.triggerLabel(t.id) }, t));
      if (c && c.incident && (!r.incident || r.incident.source !== 'manual')) {
        r.incident = { id: c.incident.id, label: c.incident.label || '', source: c.incident.source || null };
      }
      if (final) {
        r.endedAt = s.endedAt || this.clock.now();
        r.durationMs = s.durationMs || Math.max(0, r.endedAt - r.startedAt);
        r.session.stopReason = s.stopReason || null;
      }
    });
  }

  async onSessionStopped(payload) {
    if (!payload || !payload.session) return;
    const sid = payload.session.sessionId;
    const id = this.activeBySession.get(sid);
    if (!id) return;
    const pending = this.pendingSaves.get(id);
    if (pending) { this.scheduler.clear(pending); this.pendingSaves.delete(id); }
    this.activeBySession.delete(sid);
    const cap = this.captures.get(id);
    if (cap && this.activeBySrc.get(cap.src) === id) this.activeBySrc.delete(cap.src);
    await this.applySession(id, payload, true);
    if (!cap) return;
    if (cap.mode !== 'video') { await this.finalize(id, null); return; }
    // Capture already failed on the client: nothing more will arrive.
    if (cap.failed && CAPTURE_FATAL.has(cap.failed.code)) { await this.finalize(id, null); return; }
    cap.state = 'stopping';
    await this.records.update(id, (r) => { r.status = STATUS.PROCESSING; r.capture.state = 'stopping'; });
    const dropped = payload.session.stopReason === 'player_dropped' || !this.fivem.exists(cap.src);
    if (!dropped) this.net.send(cap.src, 'dutycam:evidence:capture', { v: 1, op: 'stop', id });
    const grace = dropped ? 3000 : this.config.Capture.chunkSeconds * 1000 + 25000;
    cap.timers.finish = this.scheduler.set(() => this.finalize(id, dropped ? 'player_dropped' : 'client_did_not_finish'), grace);
  }

  onIncidentChanged(payload) {
    if (!payload) return;
    const id = this.activeBySrc.get(Number(payload.playerId));
    if (!id) return;
    const inc = payload.incident;
    this.records.update(id, (r) => {
      if (r.incident && r.incident.source === 'manual') return false;
      r.incident = inc ? { id: inc.id, label: inc.label || '', source: inc.source || null } : r.incident;
      return true;
    }).catch(() => {});
  }

  // ── Messages from the capturing client ──────────────────────────────────

  ownCapture(src, id) {
    const cap = this.captures.get(id);
    return cap && cap.src === Number(src) && !cap.finalizing ? cap : null;
  }

  async onClientStarted(src, data) {
    const cap = this.ownCapture(src, data && data.id);
    if (!cap) return;
    cap.clientStarted = true;
    if (cap.timers.start) { this.scheduler.clear(cap.timers.start); cap.timers.start = null; }
    if (cap.failed && cap.failed.code === 'client_no_response') cap.failed = null;
    const loc = {};
    if (isPlainObject(data.location)) {
      for (const k of LOCATION_KEYS) if (data.location[k]) loc[k] = sanitizeText(data.location[k], 64);
    }
    await this.records.update(cap.id, (r) => {
      r.capture.state = 'capturing';
      r.capture.transport = data.transport === 'game' ? 'game' : 'http';
      r.capture.codec = sanitizeText(data.codec, 40);
      r.capture.width = Number(data.width) || null;
      r.capture.height = Number(data.height) || null;
      r.capture.fps = Number(data.fps) || null;
      r.capture.burnIn = !!data.burnIn;
      r.capture.clientStartedAt = this.clock.now();
      r.capture.warnings = r.capture.warnings.filter((w) => w !== 'client_no_response');
      if (Object.keys(loc).length) r.location = loc;
    });
    this.audit.append('capture.started', this.actorFor(src), cap.id, { codec: sanitizeText(data.codec, 40), transport: data.transport === 'game' ? 'game' : 'http' });
  }

  /** Chunk over the game connection. Returns the ack. */
  async onClientChunk(src, data) {
    const cap = data && this.ownCapture(src, data.id);
    if (!cap || cap.mode !== 'video') return { ok: false, reason: 'not_capturing' };
    if (typeof data.data !== 'string' || data.data.length > 16 * 1024 * 1024) return { ok: false, reason: 'bad_chunk' };
    const buf = Buffer.from(data.data, 'base64');
    const r = await this.uploads.append(cap.id, Number(data.seq), buf, 'game');
    this.afterChunk(cap, r);
    return r;
  }

  /** Chunk over HTTP (already token-checked). */
  async onHttpChunk(id, license, seq, buf) {
    const cap = this.captures.get(id);
    if (!cap || cap.finalizing || cap.mode !== 'video') return { ok: false, reason: 'not_capturing', status: 409 };
    if (cap.license && license && cap.license !== license) return { ok: false, reason: 'not_owner', status: 403 };
    const r = await this.uploads.append(id, seq, buf, 'http');
    this.afterChunk(cap, r);
    return Object.assign({ status: r.ok ? 200 : r.reason === 'file_too_large' ? 413 : 409 }, r);
  }

  afterChunk(cap, r) {
    if (r.ok && !cap.clientStarted) cap.clientStarted = true;
    if (r.reason === 'file_too_large' && !cap.sizeWarned) {
      cap.sizeWarned = true;
      this.records.update(cap.id, (rec) => { rec.capture.warnings.push('size_limit_reached'); }).catch(() => {});
      this.net.send(cap.src, 'dutycam:evidence:capture', { v: 1, op: 'limit', id: cap.id });
    }
    if (cap.completed && r.ok && r.next >= cap.completed.chunks) this.finalize(cap.id, null);
  }

  async onClientComplete(src, data) {
    const cap = data && this.ownCapture(src, data.id);
    if (!cap) return;
    const thumb = typeof data.thumb === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]{100,200000}$/.test(data.thumb) ? data.thumb : null;
    cap.completed = {
      chunks: Math.max(0, Number(data.chunks) || 0),
      durationMs: Number(data.durationMs) || null,
      frames: Number(data.frames) || null,
      blackRatio: Number.isFinite(Number(data.blackRatio)) ? Number(data.blackRatio) : null,
      dropped: Number(data.droppedChunks) || 0,
      thumb,
    };
    const up = this.uploads.get(cap.id);
    if (!up || up.next >= cap.completed.chunks || cap.failed) { this.finalize(cap.id, null); return; }
    // Wait briefly for chunks still in flight; afterChunk() finalizes as soon as the last one lands.
    if (cap.timers.finish) this.scheduler.clear(cap.timers.finish);
    cap.timers.finish = this.scheduler.set(() => this.finalize(cap.id, 'chunks_missing'), 15000);
  }

  async onClientError(src, data) {
    const cap = data && this.ownCapture(src, data.id);
    if (!cap) return;
    const code = /^[a-z_]{2,40}$/.test(String(data.code)) ? String(data.code) : 'unknown';
    const message = sanitizeText(data.message, 300);
    this.audit.append('capture.error', this.actorFor(src), cap.id, { code, message });
    if (CAPTURE_FATAL.has(code)) {
      cap.failed = { code, message };
      this.log.warn(`Evidence ${cap.id}: capture failed on client ${src} (${code}) ${message}`);
      await this.records.update(cap.id, (r) => { r.capture.state = 'failed'; r.capture.warnings.push(code); });
      if (cap.state !== 'stopping') this.net.send(cap.src, 'dutycam:evidence:capture', { v: 1, op: 'abort', id: cap.id });
    } else {
      await this.records.update(cap.id, (r) => { if (!r.capture.warnings.includes(code)) r.capture.warnings.push(code); });
    }
  }

  onPlayerDropped(src) {
    const id = this.activeBySrc.get(Number(src));
    if (!id) return;
    const cap = this.captures.get(id);
    // Core will close the session (player_dropped); make sure we finalize even if core is gone.
    if (cap && !cap.finalizing && !this.core.available()) {
      cap.timers.finish = this.scheduler.set(() => this.finalize(id, 'player_dropped'), 3000);
    }
  }

  // ── Finalizing ───────────────────────────────────────────────────────────

  async finalize(id, reason) {
    const cap = this.captures.get(id);
    if (cap) {
      if (cap.finalizing) return;
      cap.finalizing = true;
      for (const k of Object.keys(cap.timers)) if (cap.timers[k]) this.scheduler.clear(cap.timers[k]);
      if (this.activeBySrc.get(cap.src) === id) this.activeBySrc.delete(cap.src);
      if (this.activeBySession.get(cap.sessionId) === id) this.activeBySession.delete(cap.sessionId);
    }
    const rec = await this.records.get(id);
    if (!rec) { this.captures.delete(id); await this.uploads.discard(id); return; }
    const mode = cap ? cap.mode : (rec.capture && rec.capture.mode) || 'video';
    let status;
    let statusReason = reason || null;
    let media = null;
    const capturePatch = {};
    let thumb = false;

    if (mode === 'metadata') {
      await this.uploads.discard(id);
      status = STATUS.METADATA_ONLY;
      statusReason = (cap && cap.reason) || statusReason;
    } else if (cap && cap.failed && (cap.failed.code === 'black_frames' || cap.failed.code === 'no_game_view' || !this.uploads.get(id) || this.uploads.get(id).bytes === 0)) {
      await this.uploads.discard(id);
      status = STATUS.CAPTURE_FAILED;
      statusReason = cap.failed.code;
    } else {
      const r = await this.uploads.finalize(id, this.paths.mediaRel(id, rec.startedAt));
      if (r.ok) {
        media = r.media;
        const complete = cap && cap.completed && !reason && !media.truncated;
        status = complete ? STATUS.AVAILABLE : STATUS.RECOVERED;
        if (!complete && !statusReason) statusReason = media.truncated ? 'partial_upload' : 'client_did_not_finish';
        if (media.limitReached) statusReason = 'size_limit_reached';
        if (cap && cap.failed) { status = STATUS.RECOVERED; statusReason = cap.failed.code; }
        if (cap && cap.completed && cap.completed.blackRatio !== null) media.blackRatio = cap.completed.blackRatio;
      } else {
        status = cap && cap.failed ? STATUS.CAPTURE_FAILED : STATUS.UPLOAD_FAILED;
        statusReason = cap && cap.failed ? cap.failed.code : r.reason;
        if (r.kept) capturePatch.quarantined = r.kept;
        if (r.uploadSha256) capturePatch.uploadSha256 = r.uploadSha256;
      }
    }

    if (cap && cap.completed && cap.completed.thumb && media) {
      try {
        await fs.promises.writeFile(this.paths.thumbFile(id), Buffer.from(cap.completed.thumb.split(',')[1], 'base64'));
        thumb = true;
      } catch (e) { this.log.warn(`Thumbnail for ${id} not saved: ${e.message}`); }
    }

    // Apply atomically to the CURRENT record: notes, tags or edits made while
    // the video was processing must not be overwritten by the copy read above.
    const finishedAt = this.clock.now();
    const final = await this.records.update(id, (r) => {
      r.status = status;
      r.statusReason = statusReason;
      r.media = media;
      if (thumb) r.thumb = true;
      Object.assign(r.capture, capturePatch, { state: 'done', finishedAt });
      if (cap && cap.completed) r.capture.client = { chunks: cap.completed.chunks, frames: cap.completed.frames, durationMs: cap.completed.durationMs, droppedChunks: cap.completed.dropped };
      if (!r.endedAt) { r.endedAt = finishedAt; r.durationMs = r.endedAt - r.startedAt; }
    });
    this.captures.delete(id);

    this.audit.append('evidence.finalized', SYSTEM, id, {
      status, reason: statusReason,
      sha256: media ? media.sha256 : null, uploadSha256: media ? media.uploadSha256 : null,
      size: media ? media.size : 0, durationMs: media ? media.durationMs : null,
    });
    this.emitPublic('dutycam:v1:evidence:finalized', { v: 1, id, status, playerId: cap ? cap.src : null, sessionId: (final || rec).session.id });
    this.log.info(`Evidence ${id} ${status}${statusReason ? ` (${statusReason})` : ''}${media ? ` — ${(media.size / 1048576).toFixed(1)} MB, ${Math.round(media.durationMs / 1000)} s` : ''}`);

    if (cap && !this.stopping) {
      if (status === STATUS.AVAILABLE) this.notify(cap.src, 'ev_saved', { id }, 'success');
      else if (status === STATUS.RECOVERED) this.notify(cap.src, 'ev_recovered', { id }, 'warning');
      else if (status === STATUS.CAPTURE_FAILED) this.notify(cap.src, 'ev_capture_failed', { id, reason: this.t(`reason_${statusReason}`) }, 'error');
      else if (status === STATUS.UPLOAD_FAILED) this.notify(cap.src, 'ev_upload_failed', { id }, 'error');
    }
  }

  // ── Startup / shutdown ──────────────────────────────────────────────────

  /** Recovers uploads and records interrupted by a restart or crash. */
  async recover() {
    const results = { recovered: 0, failed: 0, closed: 0 };
    for (const left of this.uploads.leftovers()) {
      if (!this.records.has(left.id)) {
        await this.uploads.quarantine(left.id);
        this.log.warn(`Upload ${left.id} has no record; moved to uploads/failed`);
        results.failed++;
        continue;
      }
      await this.finalize(left.id, 'server_restart');
      const s = this.records.summary(left.id);
      if (s && s.status === STATUS.RECOVERED) results.recovered++; else results.failed++;
    }
    for (const s of this.records.all()) {
      if (s.status !== STATUS.RECORDING && s.status !== STATUS.PROCESSING) continue;
      if (this.captures.has(s.id)) continue;
      await this.records.update(s.id, (r) => {
        r.status = r.capture && r.capture.mode === 'metadata' ? STATUS.METADATA_ONLY : STATUS.UPLOAD_FAILED;
        r.statusReason = 'server_restart';
        if (!r.endedAt) { r.endedAt = r.updatedAt || r.startedAt; r.durationMs = Math.max(0, r.endedAt - r.startedAt); }
      });
      this.audit.append('evidence.finalized', SYSTEM, s.id, { status: 'interrupted', reason: 'server_restart' });
      results.closed++;
    }
    return results;
  }

  /** Creates records for sessions already running in core (evidence started late or restarted). */
  async attachActiveSessions() {
    let n = 0;
    for (const item of this.core.activeSessions()) {
      if (!item || !item.session || this.activeBySession.has(item.session.sessionId)) continue;
      const id = await this.onSessionStarted({ v: 1, playerId: item.session.playerId, session: item.session, context: item.context }, { resumed: true });
      if (id) n++;
    }
    return n;
  }

  /** Resource stopping: stop clients, keep partial uploads for recovery on the next start. */
  async shutdown() {
    this.stopping = true;
    if (this.retentionTimer) clearInterval(this.retentionTimer);
    for (const cap of this.captures.values()) {
      for (const k of Object.keys(cap.timers)) if (cap.timers[k]) this.scheduler.clear(cap.timers[k]);
      if (cap.mode === 'video' && this.fivem.exists(cap.src)) this.net.send(cap.src, 'dutycam:evidence:capture', { v: 1, op: 'stop', id: cap.id, shutdown: true });
    }
    await this.records.flush();
    await this.audit.flush();
  }

  actorFor(src) {
    const ctx = this.core.context(Number(src));
    const license = ctx ? ctx.license : this.fivem.license(src);
    return { type: 'player', src: Number(src), name: ctx && ctx.identity ? ctx.identity.name : this.fivem.name(src), license };
  }

  // ── Retention ────────────────────────────────────────────────────────────

  startRetention() {
    const R = this.config.Retention;
    if (!R.enabled) return;
    const run = () => this.runRetention().catch((e) => this.log.error(`Retention run failed: ${e.message}`));
    this.retentionTimer = setInterval(run, R.checkEveryMinutes * 60000);
    this.scheduler.set(run, 30000);
  }

  async runRetention() {
    const R = this.config.Retention;
    const DAY = 86400000;
    const now = this.clock.now();
    const actor = { type: 'system', name: 'Retention policy' };
    const out = { archived: 0, trashed: 0, purged: 0 };
    // Per-department overrides from dutycam-core (departments.lua → evidence.retention).
    const overrides = new Map();
    if (this.core.available()) {
      for (const d of this.core.departments() || []) {
        const o = d && d.evidence && d.evidence.retention;
        if (!o) continue;
        const clean = {};
        for (const k of ['archiveAfterDays', 'trashAfterDays', 'purgeTrashAfterDays']) if (Number.isInteger(o[k]) && o[k] >= 0) clean[k] = o[k];
        if (Object.keys(clean).length) overrides.set(d.id, clean);
      }
    }
    const base = R;
    for (const s of this.records.all()) {
      if (s.flags.legalHold || s.status === STATUS.RECORDING || s.status === STATUS.PROCESSING) continue;
      const R = (s.department && overrides.get(s.department.id)) ? Object.assign({}, base, overrides.get(s.department.id)) : base;
      const exempt = R.keepFlagged && s.flags.flagged;
      const age = now - s.startedAt;
      if (s.deleted) {
        if (R.purgeTrashAfterDays && !exempt && now - s.deleted.at > R.purgeTrashAfterDays * DAY) {
          await this.purge(s.id, actor, `Retention: in trash for more than ${R.purgeTrashAfterDays} days`);
          out.purged++;
        }
        continue;
      }
      if (R.trashAfterDays && !exempt && age > R.trashAfterDays * DAY) {
        await this.trash(s.id, actor, `Retention: older than ${R.trashAfterDays} days`);
        out.trashed++;
      } else if (R.archiveAfterDays && !s.archived && age > R.archiveAfterDays * DAY) {
        await this.setArchived(s.id, true, actor, 'retention');
        out.archived++;
      }
    }
    if (out.archived || out.trashed || out.purged) this.log.info(`Retention: ${out.archived} archived, ${out.trashed} moved to trash, ${out.purged} purged`);
    return out;
  }

  // ── Item operations shared by the UI actions and retention ──────────────

  async setArchived(id, archived, actor, reason) {
    let changed = false;
    const rec = await this.records.update(id, (r) => {
      if (r.deleted || r.archived === archived) return false;
      r.archived = archived;
      r.archivedAt = archived ? this.clock.now() : null;
      changed = true;
      return true;
    });
    if (changed) this.audit.append(archived ? 'evidence.archived' : 'evidence.unarchived', actor, id, { reason: reason || null });
    return changed ? rec : null;
  }

  async trash(id, actor, reason) {
    let changed = false;
    const rec = await this.records.update(id, (r) => {
      if (r.deleted || r.flags.legalHold) return false;
      r.deleted = { at: this.clock.now(), by: actor, reason: reason || '' };
      changed = true;
      return true;
    });
    if (!changed) return null;
    this.audit.append('evidence.trashed', actor, id, { reason: reason || '' });
    this.emitPublic('dutycam:v1:evidence:deleted', { v: 1, id, permanent: false });
    return rec;
  }

  async restore(id, actor) {
    let changed = false;
    const rec = await this.records.update(id, (r) => {
      if (!r.deleted) return false;
      r.deleted = null;
      changed = true;
      return true;
    });
    if (!changed) return null;
    this.audit.append('evidence.restored', actor, id, {});
    return rec;
  }

  async purge(id, actor, reason) {
    const rec = await this.records.get(id);
    if (!rec || rec.flags.legalHold) return false;
    if (rec.media && rec.media.file) await fs.promises.unlink(this.paths.resolve(rec.media.file)).catch(() => {});
    await fs.promises.unlink(this.paths.thumbFile(id)).catch(() => {});
    await this.records.remove(id);
    // The audit entry is the tombstone: it keeps what was destroyed and by whom.
    this.audit.append('evidence.purged', actor, id, {
      reason: reason || '', officer: rec.officer.name, unitId: rec.officer.unitId, startedAt: rec.startedAt,
      status: rec.status, sha256: rec.media ? rec.media.sha256 : null, size: rec.media ? rec.media.size : 0,
    });
    this.emitPublic('dutycam:v1:evidence:deleted', { v: 1, id, permanent: true });
    return true;
  }
}

module.exports = { EvidenceService, SYSTEM, CAPTURE_FATAL };
