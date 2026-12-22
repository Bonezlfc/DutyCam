'use strict';
/**
 * Chunked uploads.
 *
 * The client uploads its MediaRecorder output every few seconds. Chunks must
 * arrive in sequence (0, 1, 2 …); a repeated chunk is acknowledged without
 * being written twice, a gap is refused with the expected number. Bytes are
 * appended to uploads/<id>.part and hashed as they arrive (the "upload
 * hash"). A small sidecar file lets a restart find and recover interrupted
 * uploads. Finalizing turns the part file into a playable WebM in media/.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { finalizeWebm, hashFile, WebmError } = require('./webm');
const { isEvidenceId } = require('./paths');

class UploadManager {
  /**
   * @param {object} o
   * @param {object} o.paths
   * @param {object} o.log
   * @param {number} o.maxBytes   per file
   * @param {{now:()=>number}} [o.clock]
   */
  constructor(o) {
    this.paths = o.paths;
    this.log = o.log;
    this.maxBytes = o.maxBytes;
    this.clock = o.clock || { now: Date.now };
    this.active = new Map(); // id -> state
  }

  get(id) { return this.active.get(id) || null; }
  list() { return [...this.active.values()]; }

  /** Starts (or re-opens) an upload for an evidence item. */
  begin(id, owner) {
    const existing = this.active.get(id);
    if (existing) return existing;
    const st = {
      id,
      owner: { src: owner.src, license: owner.license },
      file: this.paths.partFile(id),
      bytes: 0,
      next: 0,
      hash: crypto.createHash('sha256'),
      startedAt: this.clock.now(),
      lastChunkAt: null,
      queue: Promise.resolve(),
      limitReached: false,
      closed: false,
      transport: null,
    };
    fs.writeFileSync(st.file, Buffer.alloc(0));
    fs.writeFileSync(this.paths.partMeta(id), JSON.stringify({ v: 1, id, owner: st.owner, startedAt: st.startedAt }));
    this.active.set(id, st);
    return st;
  }

  /**
   * Appends chunk `seq`. Resolves { ok, next } or { ok:false, reason, next }.
   * Calls for one upload are serialized, so concurrent arrivals stay ordered.
   */
  append(id, seq, data, transport) {
    const st = this.active.get(id);
    if (!st || st.closed) return Promise.resolve({ ok: false, reason: 'not_uploading', next: null });
    const run = async () => {
      if (!Number.isInteger(seq) || seq < 0) return { ok: false, reason: 'bad_sequence', next: st.next };
      if (seq < st.next) return { ok: true, next: st.next, duplicate: true };
      if (seq > st.next) return { ok: false, reason: 'out_of_order', next: st.next };
      if (!data || !data.length) return { ok: false, reason: 'empty', next: st.next };
      if (st.bytes + data.length > this.maxBytes) {
        st.limitReached = true;
        return { ok: false, reason: 'file_too_large', next: st.next };
      }
      await fs.promises.appendFile(st.file, data);
      st.hash.update(data);
      st.bytes += data.length;
      st.next = seq + 1;
      st.lastChunkAt = this.clock.now();
      if (transport) st.transport = transport;
      return { ok: true, next: st.next };
    };
    const p = st.queue.then(run, run);
    st.queue = p.catch(() => {});
    return p;
  }

  /**
   * Finalizes the upload into media/. Resolves
   * { ok:true, media:{…} } or { ok:false, reason, bytes }.
   */
  async finalize(id, mediaRel) {
    const st = this.active.get(id);
    const file = this.paths.partFile(id);
    if (st) { st.closed = true; await st.queue; }
    let uploadSha256 = null;
    let bytes = 0;
    try {
      bytes = (await fs.promises.stat(file)).size;
      uploadSha256 = st ? st.hash.digest('hex') : await hashFile(file);
    } catch (e) {
      this.active.delete(id);
      return { ok: false, reason: 'no_upload', bytes: 0 };
    }
    if (!bytes) {
      await this.discard(id);
      return { ok: false, reason: 'no_data', bytes: 0 };
    }
    const dst = this.paths.resolve(mediaRel);
    await fs.promises.mkdir(path.dirname(dst), { recursive: true });
    const tmp = `${dst}.tmp`;
    try {
      const r = await finalizeWebm(file, tmp);
      await fs.promises.rename(tmp, dst);
      await this.discard(id);
      return {
        ok: true,
        media: {
          file: mediaRel, mime: 'video/webm', size: r.size, sha256: r.sha256, uploadSha256, uploadBytes: bytes,
          durationMs: r.durationMs, frames: r.frames, clusters: r.clusters, cues: r.cues,
          truncated: r.truncated, trimmedBytes: r.trimmedBytes, limitReached: !!(st && st.limitReached),
        },
      };
    } catch (e) {
      await fs.promises.unlink(tmp).catch(() => {});
      const reason = e instanceof WebmError ? e.code : 'finalize_error';
      if (!(e instanceof WebmError)) this.log.error(`Finalizing ${id} failed: ${e && e.stack ? e.stack : e}`);
      // Keep the raw upload for manual inspection when it was not empty.
      const kept = await this.quarantine(id);
      return { ok: false, reason, bytes, uploadSha256, kept };
    }
  }

  /** Moves a broken part file aside (uploads/failed/) instead of deleting it. */
  async quarantine(id) {
    this.active.delete(id);
    const dir = path.join(this.paths.uploads, 'failed');
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.rename(this.paths.partFile(id), path.join(dir, `${id}.webm`));
      await fs.promises.unlink(this.paths.partMeta(id)).catch(() => {});
      return `uploads/failed/${id}.webm`;
    } catch (e) {
      return null;
    }
  }

  async discard(id) {
    const st = this.active.get(id);
    if (st) { st.closed = true; await st.queue.catch(() => {}); }
    this.active.delete(id);
    await fs.promises.unlink(this.paths.partFile(id)).catch(() => {});
    await fs.promises.unlink(this.paths.partMeta(id)).catch(() => {});
  }

  /** Interrupted uploads left by a previous run: [{ id, owner, startedAt, bytes }]. */
  leftovers() {
    let files = [];
    try { files = fs.readdirSync(this.paths.uploads).filter((f) => f.endsWith('.part.json')); } catch (e) { return []; }
    const out = [];
    for (const f of files) {
      const id = f.slice(0, -'.part.json'.length);
      if (!isEvidenceId(id) || this.active.has(id)) continue;
      let meta = {};
      try { meta = JSON.parse(fs.readFileSync(path.join(this.paths.uploads, f), 'utf8')); } catch (e) { meta = {}; }
      let bytes = 0;
      try { bytes = fs.statSync(this.paths.partFile(id)).size; } catch (e) { bytes = 0; }
      out.push({ id, owner: meta.owner || null, startedAt: meta.startedAt || null, bytes });
    }
    return out;
  }
}

module.exports = { UploadManager };
