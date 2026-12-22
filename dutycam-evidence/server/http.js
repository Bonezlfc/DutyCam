'use strict';
/**
 * HTTP endpoint (FiveM SetHttpHandler), served at
 *   http://<server>:<port>/dutycam-evidence/...
 *
 *   GET  /ping                     reachability check for the client
 *   PUT  /upload/<id>/<seq>        one recording chunk (X-DutyCam-Token)
 *   GET  /media/<id>?t=<token>     the finalized video, with Range support
 *
 * Binary answers must reach res.send as a plain ArrayBuffer, never a Node
 * Buffer: see toWire() below. That mistake crashed the whole server the
 * first time a video was opened on a live server (21 December 2026).
 *
 * Keep every answer to one writeHead + one send. FXServer sends each answer
 * chunked (it drops any Content-Length we set). Its network code also warns
 * of a race when a connection closes mid-write, so the viewer
 * (html/js/media.js) never cancels a request, as a precaution.
 *
 * Everything else is answered over the game connection (net.js). Tokens are
 * short-lived HMACs bound to one evidence item and one player.
 */

const fs = require('fs');
const { RateLimiter } = require('./lib/ratelimit');
const { isEvidenceId } = require('./store/paths');

const MAX_CHUNK = 16 * 1024 * 1024;
const MAX_RANGE = 4 * 1024 * 1024;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, X-DutyCam-Token',
  'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
  'Access-Control-Max-Age': '600',
};

/**
 * What res.send / res.write may be given. FiveM packs their arguments with
 * msgpack, and with its codec only a string or a plain ArrayBuffer arrives
 * as bytes: a Node Buffer (any typed array) is packed as a map of byte
 * indexes, FXServer fails to read that as a string, and the uncaught error
 * takes the whole server down (citizenfx/fivem#3045). Cfx's own
 * @citizenfx/http-wrapper converts the same way.
 */
function toWire(body) {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string' || body instanceof ArrayBuffer) return body;
  if (ArrayBuffer.isView(body)) return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
  return JSON.stringify(body);
}

function header(req, name) {
  const h = req.headers || {};
  const want = name.toLowerCase();
  for (const k of Object.keys(h)) if (k.toLowerCase() === want) return Array.isArray(h[k]) ? h[k][0] : h[k];
  return undefined;
}

function parseRange(value, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(value || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start;
  let end;
  if (m[1] === '') { start = Math.max(0, size - Number(m[2])); end = size - 1; } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return { invalid: true };
  return { start, end: Math.min(end, start + MAX_RANGE - 1) };
}

/**
 * @param {object} o  { service, tokens, log, now }
 * @returns {(req, res) => void} handler for SetHttpHandler
 */
const PLAYED_DEDUPE_MS = 5 * 60 * 1000;

function createHttpHandler({ service, tokens, log, now, nameOf }) {
  const lastPlayed = new Map(); // `${license}:${id}` -> time of last audit entry
  const limiter = new RateLimiter({ now }).define('bad', 30, 0.5).define('media', 120, 30);
  const S = service;

  function send(res, status, body, headers) {
    const isBuf = Buffer.isBuffer(body);
    const payload = toWire(body);
    res.writeHead(status, Object.assign({}, CORS, {
      'Content-Type': isBuf ? 'application/octet-stream' : 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }, headers || {}));
    res.send(payload);
  }

  const rejectBad = (req, res, status, reason) => {
    const ip = req.address || 'unknown';
    if (!limiter.take('bad', ip)) return send(res, 429, { ok: false, reason: 'rate_limited' });
    return send(res, status, { ok: false, reason });
  };

  async function upload(req, res, id, seq, body) {
    const token = header(req, 'x-dutycam-token');
    const p = tokens.verify(token, 'up', id);
    if (!p) return rejectBad(req, res, 401, 'bad_token');
    if (!body || !body.length) return send(res, 400, { ok: false, reason: 'empty' });
    if (body.length > MAX_CHUNK) return send(res, 413, { ok: false, reason: 'chunk_too_large' });
    const r = await S.onHttpChunk(id, p.lic, seq, body);
    return send(res, r.status || (r.ok ? 200 : 409), { ok: r.ok, next: r.next, reason: r.reason || null, duplicate: !!r.duplicate });
  }

  async function media(req, res, id, token) {
    const p = tokens.verify(token, 'media', id);
    if (!p) return rejectBad(req, res, 401, 'bad_token');
    if (!limiter.take('media', p.lic || req.address)) return send(res, 429, { ok: false, reason: 'rate_limited' });
    const s = S.records.summary(id);
    if (!s || !s.hasVideo) return send(res, 404, { ok: false, reason: 'not_found' });
    const rec = await S.records.get(id);
    const file = S.paths.resolve(rec.media.file);
    let size;
    try { size = (await fs.promises.stat(file)).size; } catch (e) { return send(res, 404, { ok: false, reason: 'missing' }); }
    const range = parseRange(header(req, 'range'), size);
    if (range && range.invalid) return send(res, 416, '', { 'Content-Range': `bytes */${size}` });
    const start = range ? range.start : 0;
    const end = range ? range.end : Math.min(size - 1, MAX_RANGE - 1);
    const len = end - start + 1;
    const buf = Buffer.alloc(len);
    const fh = await fs.promises.open(file, 'r');
    try { await fh.read(buf, 0, len, start); } finally { await fh.close(); }
    // A player opening a video makes several requests from byte 0 (probe,
    // metadata, seeks back to the start): log one "played" per viewer per item.
    const key = `${p.lic}:${id}`;
    if (start === 0 && !(now() - (lastPlayed.get(key) || -Infinity) < PLAYED_DEDUPE_MS)) {
      lastPlayed.set(key, now());
      if (lastPlayed.size > 2000) lastPlayed.delete(lastPlayed.keys().next().value);
      S.audit.append('evidence.played', { type: 'player', license: p.lic || null, name: (nameOf && nameOf(p.lic)) || null }, id, { transport: 'http' });
    }
    return send(res, 206, buf, {
      'Content-Type': 'video/webm',
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Cache-Control': 'private, max-age=300',
    });
  }

  return function handler(req, res) {
    let url;
    try { url = new URL(req.path, 'http://local'); } catch (e) { return send(res, 400, { ok: false }); }
    const parts = url.pathname.split('/').filter(Boolean);
    const method = String(req.method || 'GET').toUpperCase();

    if (method === 'OPTIONS') return send(res, 204, '');
    if (method === 'GET' && parts.length === 1 && parts[0] === 'ping') return send(res, 200, { ok: true, v: 1, name: 'dutycam-evidence' });

    if (method === 'PUT' && parts.length === 3 && parts[0] === 'upload') {
      const id = parts[1];
      const seq = Number(parts[2]);
      if (!isEvidenceId(id) || !Number.isInteger(seq) || seq < 0) return rejectBad(req, res, 400, 'bad_request');
      // The token is a header: refuse forged uploads before touching the body.
      if (!tokens.verify(header(req, 'x-dutycam-token'), 'up', id)) return rejectBad(req, res, 401, 'bad_token');
      let done = false;
      req.setDataHandler((data) => {
        if (done) return;
        done = true;
        const body = data instanceof ArrayBuffer ? Buffer.from(data) : Buffer.isBuffer(data) ? data : ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : null;
        upload(req, res, id, seq, body).catch((e) => {
          log.error(`Upload ${id}/${seq} failed: ${e && e.stack ? e.stack : e}`);
          send(res, 500, { ok: false, reason: 'server_error' });
        });
      }, 'binary');
      return undefined;
    }

    if (method === 'GET' && parts.length === 2 && parts[0] === 'media') {
      const id = parts[1];
      if (!isEvidenceId(id)) return rejectBad(req, res, 400, 'bad_request');
      media(req, res, id, url.searchParams.get('t')).catch((e) => {
        log.error(`Media ${id} failed: ${e && e.stack ? e.stack : e}`);
        send(res, 500, { ok: false, reason: 'server_error' });
      });
      return undefined;
    }
    return send(res, 404, { ok: false, reason: 'not_found' });
  };
}

module.exports = { createHttpHandler, parseRange, toWire };
