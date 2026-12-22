'use strict';
/**
 * Storage layout and path safety.
 *
 *   <root>/records/<id>.json        one metadata file per evidence item
 *   <root>/media/<YYYY-MM>/<id>.webm finalized video
 *   <root>/thumbs/<id>.jpg           library preview
 *   <root>/uploads/<id>.part(.json)  uploads in progress (recovered on restart)
 *   <root>/audit/audit-<YYYY-MM>.jsonl  hash-chained audit log
 *
 * Evidence IDs are validated against a strict pattern before they are ever
 * used in a path, and every resolved path must stay inside the root.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ID_RE = /^[A-Z0-9]{2,6}-\d{8}-[0-9A-HJKMNP-TV-Z]{6}$/;

function isEvidenceId(id) { return typeof id === 'string' && ID_RE.test(id); }

function createPaths(root) {
  const abs = path.resolve(root);
  const dir = (name) => path.join(abs, name);
  const within = (p) => {
    const rel = path.relative(abs, p);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  const guardId = (id) => { if (!isEvidenceId(id)) throw new Error(`invalid evidence id ${JSON.stringify(id)}`); return id; };

  const paths = {
    root: abs,
    records: dir('records'),
    media: dir('media'),
    thumbs: dir('thumbs'),
    uploads: dir('uploads'),
    audit: dir('audit'),
    recordFile: (id) => path.join(abs, 'records', `${guardId(id)}.json`),
    thumbFile: (id) => path.join(abs, 'thumbs', `${guardId(id)}.jpg`),
    partFile: (id) => path.join(abs, 'uploads', `${guardId(id)}.part`),
    partMeta: (id) => path.join(abs, 'uploads', `${guardId(id)}.part.json`),
    /** Relative media path stored in the record, e.g. media/2026-12/DC-…webm */
    mediaRel: (id, at) => {
      const d = new Date(at);
      const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      return `media/${month}/${guardId(id)}.webm`;
    },
    /** Resolves a stored relative path; throws if it escapes the root. */
    resolve(rel) {
      if (typeof rel !== 'string' || !/^[A-Za-z0-9_\-][A-Za-z0-9_\-./]{0,199}$/.test(rel) || rel.includes('..')) throw new Error('invalid stored path');
      const p = path.join(abs, rel);
      if (!within(p)) throw new Error('path escapes storage root');
      return p;
    },
    ensure() {
      for (const d of [abs, paths.records, paths.media, paths.thumbs, paths.uploads, paths.audit]) fs.mkdirSync(d, { recursive: true });
    },
    /** Proves the folder is writable (FiveM's filesystem sandbox may deny it). */
    probe() {
      const f = path.join(abs, `.probe-${crypto.randomBytes(4).toString('hex')}`);
      try {
        paths.ensure();
        fs.writeFileSync(f, 'ok');
        const ok = fs.readFileSync(f, 'utf8') === 'ok';
        fs.unlinkSync(f);
        return { ok };
      } catch (e) {
        return { ok: false, error: e && e.code ? `${e.code}: ${e.message}` : String(e) };
      }
    },
  };
  return paths;
}

/** Atomic JSON write: temp file in the same folder, then rename over the target. */
async function writeJsonAtomic(file, value) {
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(value));
  try {
    await fs.promises.rename(tmp, file);
  } catch (e) {
    await fs.promises.unlink(tmp).catch(() => {});
    throw e;
  }
}

/** Folder size in bytes (recursive). */
async function folderSize(dir) {
  let total = 0;
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await folderSize(p);
    else if (e.isFile()) { try { total += (await fs.promises.stat(p)).size; } catch (err) { /* removed meanwhile */ } }
  }
  return total;
}

module.exports = { createPaths, writeJsonAtomic, folderSize, isEvidenceId, ID_RE };
