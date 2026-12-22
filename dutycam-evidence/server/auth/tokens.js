'use strict';
/**
 * Short-lived HMAC tokens for the HTTP endpoints.
 *
 *   upload token  { t:'up',    id, lic, exp }  lets one player upload one item
 *   media token   { t:'media', id, lic, exp }  lets one player stream one item
 *
 * Format: base64url(JSON payload) "." base64url(HMAC-SHA256). The secret
 * comes from the convar `dutycam_evidence_secret` (≥ 32 characters) or is
 * generated once and kept in this resource's KVP. Tokens are bound to an
 * evidence id and expire; they are never accepted for another item.
 */

const crypto = require('crypto');

const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

function createTokens(secret, clock) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('token secret must be at least 32 characters');
  const now = () => (clock ? clock.now() : Date.now());
  const mac = (data) => crypto.createHmac('sha256', secret).update(data).digest();

  function sign(type, id, license, ttlSeconds) {
    const payload = b64u(JSON.stringify({ t: type, id, lic: license || '', exp: now() + ttlSeconds * 1000 }));
    return `${payload}.${b64u(mac(payload))}`;
  }

  /** Returns the payload when valid for `type` and `id`, else null. */
  function verify(token, type, id) {
    if (typeof token !== 'string' || token.length > 600) return null;
    const dot = token.indexOf('.');
    if (dot < 1) return null;
    const payload = token.slice(0, dot);
    const sig = unb64u(token.slice(dot + 1));
    const want = mac(payload);
    if (sig.length !== want.length || !crypto.timingSafeEqual(sig, want)) return null;
    let p;
    try { p = JSON.parse(unb64u(payload).toString('utf8')); } catch (e) { return null; }
    if (!p || p.t !== type || p.id !== id || typeof p.exp !== 'number' || p.exp < now()) return null;
    return p;
  }

  return { sign, verify };
}

/** Reads the secret from the convar, or creates and stores one in KVP. */
function resolveSecret({ convar, kvGet, kvSet, log }) {
  if (typeof convar === 'string' && convar.length >= 32) return { secret: convar, source: 'convar' };
  if (typeof convar === 'string' && convar.length > 0 && log) log.warn('dutycam_evidence_secret is shorter than 32 characters and was ignored');
  let s = kvGet('evidence:secret');
  if (typeof s !== 'string' || s.length < 32) {
    s = crypto.randomBytes(32).toString('hex');
    kvSet('evidence:secret', s);
    return { secret: s, source: 'generated' };
  }
  return { secret: s, source: 'kvp' };
}

module.exports = { createTokens, resolveSecret };
