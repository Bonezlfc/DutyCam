'use strict';
/**
 * WebM (Matroska / EBML) finalizer for MediaRecorder output.
 *
 * Chromium's MediaRecorder writes "live" WebM: the Segment and every Cluster
 * have an unknown size, Info has no Duration and there is no Cues index.
 * Players then show no length and seek badly. finalizeWebm() rewrites the
 * file once, after the upload completes:
 *   - Info gets a Duration,
 *   - a SeekHead and a Cues index (one cue per cluster that starts with a
 *     keyframe) are added,
 *   - the Segment gets its real size,
 *   - a truncated tail (crash or disconnect mid-chunk) is cut at the last
 *     complete element, so recovered footage still plays.
 * Cluster bytes are copied unchanged. The SHA-256 of the output is computed
 * while it is written. The scan uses short synchronous reads and yields to
 * the event loop regularly so a large file never stalls the server tick.
 */

const fs = require('fs');
const crypto = require('crypto');

const ID = {
  EBML: 0x1A45DFA3, Segment: 0x18538067, SeekHead: 0x114D9B74, Seek: 0x4DBB, SeekID: 0x53AB, SeekPosition: 0x53AC,
  Info: 0x1549A966, TimecodeScale: 0x2AD7B1, Duration: 0x4489, Tracks: 0x1654AE6B, TrackEntry: 0xAE,
  TrackNumber: 0xD7, TrackType: 0x83, Cluster: 0x1F43B675, Timecode: 0xE7, SimpleBlock: 0xA3, BlockGroup: 0xA0,
  Block: 0xA1, ReferenceBlock: 0xFB, Cues: 0x1C53BB6B, CuePoint: 0xBB, CueTime: 0xB3, CueTrackPositions: 0xB7,
  CueTrack: 0xF7, CueClusterPosition: 0xF1, Void: 0xEC, Tags: 0x1254C367, Chapters: 0x1043A770, Attachments: 0x1941A469,
};
/** IDs that can only appear directly under Segment: they end an unknown-size Cluster. */
const SEGMENT_CHILDREN = new Set([ID.SeekHead, ID.Info, ID.Tracks, ID.Cluster, ID.Cues, ID.Tags, ID.Chapters, ID.Attachments]);
const WINDOW = 1 << 20;
const SLICE_MS = 8;

class WebmError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}

// ── Reading ─────────────────────────────────────────────────────────────────

class Reader {
  constructor(fd, size) { this.fd = fd; this.size = size; this.buf = Buffer.alloc(0); this.start = 0; }
  /** Returns `len` bytes at `off`, or null past the end of the file. */
  get(off, len) {
    if (len < 0 || off + len > this.size) return null;
    if (off < this.start || off + len > this.start + this.buf.length) {
      const n = Math.min(Math.max(len, WINDOW), this.size - off);
      const b = Buffer.allocUnsafe(n);
      fs.readSync(this.fd, b, 0, n, off);
      this.buf = b;
      this.start = off;
    }
    return this.buf.subarray(off - this.start, off - this.start + len);
  }
}

function vintLength(first) {
  for (let i = 0; i < 8; i++) if (first & (0x80 >> i)) return i + 1;
  return 0;
}

/** Element header at `off`: { id, start, dataStart, size (null = unknown) } or null if incomplete/invalid. */
function readHeader(r, off) {
  const avail = Math.min(12, r.size - off);
  if (avail < 2) return null;
  const b = r.get(off, avail);
  const idLen = vintLength(b[0]);
  if (!idLen || idLen > 4 || idLen >= avail) return null;
  let id = 0;
  for (let i = 0; i < idLen; i++) id = id * 256 + b[i];
  const szLen = vintLength(b[idLen]);
  if (!szLen || idLen + szLen > avail) return null;
  const mask = 0xff >> szLen;
  let size = b[idLen] & mask;
  let allOnes = size === mask;
  for (let i = 1; i < szLen; i++) {
    size = size * 256 + b[idLen + i];
    if (b[idLen + i] !== 0xff) allOnes = false;
  }
  return { id, start: off, dataStart: off + idLen + szLen, size: allOnes ? null : size };
}

function readUint(r, off, len) {
  const b = r.get(off, len);
  if (!b) return null;
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + b[i];
  return v;
}

function readFloat(r, off, len) {
  const b = r.get(off, len);
  if (!b) return null;
  return len === 4 ? b.readFloatBE(0) : len === 8 ? b.readDoubleBE(0) : null;
}

/** Block header (inside SimpleBlock or Block): track number, relative timecode, flags. */
function readBlockHeader(r, dataStart, dataEnd) {
  const first = r.get(dataStart, 1);
  if (!first) return null;
  const tl = vintLength(first[0]);
  if (!tl || dataStart + tl + 3 > dataEnd) return null;
  const b = r.get(dataStart, tl + 3);
  let track = b[0] & (0xff >> tl);
  for (let i = 1; i < tl; i++) track = track * 256 + b[i];
  return { track, rel: b.readInt16BE(tl), flags: b[tl + 2] };
}

function makeYield() {
  let last = Date.now();
  return async () => {
    if (Date.now() - last < SLICE_MS) return;
    await new Promise((res) => setImmediate(res));
    last = Date.now();
  };
}

function parseInfo(r, el, out) {
  const info = { start: el.start, end: el.end, children: [] };
  let off = el.dataStart;
  while (off < el.end) {
    const h = readHeader(r, off);
    if (!h || h.size === null || h.dataStart + h.size > el.end) break;
    if (h.id === ID.TimecodeScale) out.timecodeScale = readUint(r, h.dataStart, h.size) || 1000000;
    if (h.id === ID.Duration) out.existingDuration = readFloat(r, h.dataStart, h.size);
    info.children.push({ id: h.id, start: h.start, end: h.dataStart + h.size });
    off = h.dataStart + h.size;
  }
  return info;
}

function parseTracks(r, el, out) {
  let off = el.dataStart;
  while (off < el.end) {
    const h = readHeader(r, off);
    if (!h || h.size === null) break;
    const end = h.dataStart + h.size;
    if (h.id === ID.TrackEntry) {
      let num = null; let type = null; let o = h.dataStart;
      while (o < end) {
        const c = readHeader(r, o);
        if (!c || c.size === null) break;
        if (c.id === ID.TrackNumber) num = readUint(r, c.dataStart, c.size);
        if (c.id === ID.TrackType) type = readUint(r, c.dataStart, c.size);
        o = c.dataStart + c.size;
      }
      if (num !== null && (type === 1 || out.videoTrack === null)) out.videoTrack = num;
      if (type === 1) break;
    }
    off = end;
  }
  return { start: el.start, end: el.end };
}

async function scanCluster(r, h, segEnd, out, yieldNow) {
  const declaredEnd = h.size === null ? segEnd : Math.min(segEnd, h.dataStart + h.size);
  const c = { start: h.start, end: h.dataStart, timecode: null, firstKey: null, firstTrack: null, frames: 0, truncated: false };
  let off = h.dataStart;
  while (off < declaredEnd) {
    const ch = readHeader(r, off);
    if (!ch) { c.truncated = true; break; }
    if (h.size === null && SEGMENT_CHILDREN.has(ch.id)) break; // next top-level element: this cluster ended
    if (ch.size === null || ch.dataStart + ch.size > declaredEnd) { c.truncated = true; break; }
    const end = ch.dataStart + ch.size;
    if (ch.id === ID.Timecode) c.timecode = readUint(r, ch.dataStart, ch.size);
    else if (ch.id === ID.SimpleBlock || ch.id === ID.BlockGroup) {
      let bh = null; let key = false;
      if (ch.id === ID.SimpleBlock) {
        bh = readBlockHeader(r, ch.dataStart, end);
        key = !!(bh && bh.flags & 0x80);
      } else {
        let o = ch.dataStart; let ref = false;
        while (o < end) {
          const g = readHeader(r, o);
          if (!g || g.size === null || g.dataStart + g.size > end) break;
          if (g.id === ID.Block) bh = readBlockHeader(r, g.dataStart, g.dataStart + g.size);
          if (g.id === ID.ReferenceBlock) ref = true;
          o = g.dataStart + g.size;
        }
        key = !ref;
      }
      if (bh && c.timecode !== null) {
        const t = c.timecode + bh.rel;
        if (c.firstKey === null) { c.firstKey = key; c.firstTrack = bh.track; }
        if (out.videoTrack === null || bh.track === out.videoTrack) {
          if (t > out.maxTime) { out.prevTime = out.maxTime; out.maxTime = t; } else if (t > out.prevTime) out.prevTime = t;
          c.frames++;
          out.frames++;
        }
      }
    }
    off = end;
    c.end = end;
    await yieldNow();
  }
  return c.timecode === null ? null : c;
}

/** Scans a WebM file. Throws WebmError for files that are not usable WebM. */
async function analyzeFd(fd, size) {
  const r = new Reader(fd, size);
  const yieldNow = makeYield();
  const ebml = readHeader(r, 0);
  if (!ebml || ebml.id !== ID.EBML || ebml.size === null) throw new WebmError('not_webm', 'File is not WebM');
  const ebmlEnd = ebml.dataStart + ebml.size;
  const seg = readHeader(r, ebmlEnd);
  if (!seg || seg.id !== ID.Segment) throw new WebmError('no_segment', 'WebM has no Segment');
  const segEnd = seg.size === null ? size : Math.min(size, seg.dataStart + seg.size);
  const out = {
    size, ebmlEnd, segmentDataStart: seg.dataStart, pre: [], post: [], info: null, tracks: null, clusters: [],
    videoTrack: null, timecodeScale: 1000000, existingDuration: null, maxTime: 0, prevTime: 0, frames: 0, truncated: false,
  };
  let off = seg.dataStart;
  while (off < segEnd) {
    const h = readHeader(r, off);
    if (!h) { out.truncated = true; break; }
    if (h.id === ID.Cluster) {
      const c = await scanCluster(r, h, segEnd, out, yieldNow);
      if (!c) { out.truncated = true; break; }
      out.clusters.push(c);
      off = c.end;
      if (c.truncated) { out.truncated = true; break; }
      continue;
    }
    if (h.size === null || h.dataStart + h.size > segEnd) { out.truncated = true; break; }
    const el = { id: h.id, start: h.start, end: h.dataStart + h.size, dataStart: h.dataStart };
    if (h.id === ID.Info) out.info = parseInfo(r, el, out);
    else if (h.id === ID.Tracks) out.tracks = parseTracks(r, el, out);
    (out.clusters.length ? out.post : out.pre).push(el);
    off = el.end;
  }
  // Duration: last frame time plus one typical frame interval.
  const frameGap = out.frames > 1 ? Math.max(0, out.maxTime - out.prevTime) : 0;
  out.durationUnits = out.clusters.length ? out.maxTime + frameGap : 0;
  out.durationMs = Math.round(out.durationUnits * out.timecodeScale / 1e6);
  out.reader = r;
  return out;
}

async function analyze(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const a = await analyzeFd(fd, fs.fstatSync(fd).size);
    delete a.reader;
    return a;
  } finally { fs.closeSync(fd); }
}

// ── Writing ─────────────────────────────────────────────────────────────────

function encodeId(id) {
  const bytes = [];
  let v = id;
  while (v > 0) { bytes.unshift(v & 0xff); v = Math.floor(v / 256); }
  return Buffer.from(bytes);
}

/** EBML size vint; width 8 when `fixed8` (used where the value is patched later). */
function encodeSize(n, fixed8) {
  let len = 1;
  if (!fixed8) while (len < 8 && n >= Math.pow(2, 7 * len) - 1) len++;
  else len = 8;
  const b = Buffer.alloc(len);
  let v = n;
  for (let i = len - 1; i >= 0; i--) { b[i] = v % 256; v = Math.floor(v / 256); }
  b[0] |= 0x80 >> (len - 1);
  return b;
}

function uintBytes(n, width) {
  let len = width || 1;
  if (!width) while (len < 8 && n >= Math.pow(2, 8 * len)) len++;
  const b = Buffer.alloc(len);
  let v = n;
  for (let i = len - 1; i >= 0; i--) { b[i] = v % 256; v = Math.floor(v / 256); }
  return b;
}

function element(id, payload) {
  const data = Array.isArray(payload) ? Buffer.concat(payload) : payload;
  return Buffer.concat([encodeId(id), encodeSize(data.length), data]);
}

function floatElement(id, value) {
  const b = Buffer.alloc(8);
  b.writeDoubleBE(value);
  return element(id, b);
}

function buildInfo(r, info, durationUnits) {
  const kids = info.children.filter((c) => c.id !== ID.Duration).map((c) => Buffer.from(r.get(c.start, c.end - c.start)));
  kids.push(floatElement(ID.Duration, durationUnits));
  return element(ID.Info, kids);
}

function buildSeekHead(entries) {
  return element(ID.SeekHead, entries.map((e) => element(ID.Seek, [
    element(ID.SeekID, encodeId(e.id)),
    element(ID.SeekPosition, uintBytes(e.position, 8)),
  ])));
}

function buildCues(points, track) {
  return element(ID.Cues, points.map((p) => element(ID.CuePoint, [
    element(ID.CueTime, uintBytes(p.time)),
    element(ID.CueTrackPositions, [
      element(ID.CueTrack, uintBytes(track)),
      element(ID.CueClusterPosition, uintBytes(p.position)),
    ]),
  ])));
}

/**
 * Rewrites `src` into `dst` (a different path) and returns
 * { size, sha256, durationMs, frames, clusters, cues, truncated, trimmedBytes }.
 */
async function finalizeWebm(src, dst) {
  const fd = fs.openSync(src, 'r');
  let out = null;
  try {
    const size = fs.fstatSync(fd).size;
    const a = await analyzeFd(fd, size);
    const r = a.reader;
    if (!a.info || !a.tracks) throw new WebmError('no_header', 'WebM header is incomplete');
    if (!a.clusters.length || a.frames === 0) throw new WebmError('no_frames', 'WebM contains no video frames');

    const first = a.clusters[0];
    const last = a.clusters[a.clusters.length - 1];
    const ebmlBytes = Buffer.from(r.get(0, a.ebmlEnd));
    const infoBuf = buildInfo(r, a.info, a.durationUnits);
    const tracksBuf = Buffer.from(r.get(a.tracks.start, a.tracks.end - a.tracks.start));
    const skip = new Set([ID.SeekHead, ID.Void, ID.Info, ID.Tracks, ID.Cues]);
    const otherPre = a.pre.filter((e) => !skip.has(e.id)).map((e) => Buffer.from(r.get(e.start, e.end - e.start)));
    const post = a.post.filter((e) => !skip.has(e.id)).map((e) => Buffer.from(r.get(e.start, e.end - e.start)));
    const clusterBytes = last.end - first.start;

    // Positions are relative to the start of the Segment's data.
    const seekLen = buildSeekHead([{ id: ID.Info, position: 0 }, { id: ID.Tracks, position: 0 }, { id: ID.Cues, position: 0 }]).length;
    const infoPos = seekLen;
    const tracksPos = infoPos + infoBuf.length;
    const clustersPos = tracksPos + tracksBuf.length + otherPre.reduce((n, b) => n + b.length, 0);
    const postLen = post.reduce((n, b) => n + b.length, 0);
    const cuesPos = clustersPos + clusterBytes + postLen;
    const track = a.videoTrack || first.firstTrack || 1;
    const points = a.clusters.filter((c) => c.firstKey && c.frames > 0)
      .map((c) => ({ time: c.timecode, position: clustersPos + (c.start - first.start) }));
    const cuesBuf = buildCues(points.length ? points : [{ time: first.timecode, position: clustersPos }], track);
    const seekBuf = buildSeekHead([{ id: ID.Info, position: infoPos }, { id: ID.Tracks, position: tracksPos }, { id: ID.Cues, position: cuesPos }]);
    const segLen = cuesPos + cuesBuf.length;

    const head = Buffer.concat([ebmlBytes, encodeId(ID.Segment), encodeSize(segLen, true), seekBuf, infoBuf, tracksBuf, ...otherPre]);
    const hash = crypto.createHash('sha256');
    const fh = await fs.promises.open(dst, 'w');
    let written = 0;
    const write = async (b) => { hash.update(b); await fh.write(b, 0, b.length); written += b.length; };
    try {
      await write(head);
      const chunk = Buffer.allocUnsafe(WINDOW);
      let pos = first.start;
      while (pos < last.end) {
        const n = Math.min(WINDOW, last.end - pos);
        fs.readSync(fd, chunk, 0, n, pos);
        await write(chunk.subarray(0, n));
        pos += n;
      }
      for (const b of post) await write(b);
      await write(cuesBuf);
      await fh.sync();
    } finally { await fh.close(); }

    out = {
      size: written,
      sha256: hash.digest('hex'),
      durationMs: a.durationMs,
      frames: a.frames,
      clusters: a.clusters.length,
      cues: points.length,
      truncated: a.truncated,
      trimmedBytes: size - (a.truncated ? last.end : size),
    };
  } finally { fs.closeSync(fd); }
  return out;
}

/** SHA-256 of a file, read in slices. */
async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(WINDOW);
    let pos = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, WINDOW, pos);
      if (!bytesRead) break;
      hash.update(buf.subarray(0, bytesRead));
      pos += bytesRead;
    }
  } finally { await fh.close(); }
  return hash.digest('hex');
}

module.exports = { finalizeWebm, analyze, hashFile, WebmError, ID, encodeSize, encodeId };
