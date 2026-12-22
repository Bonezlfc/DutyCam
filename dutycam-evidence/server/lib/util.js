'use strict';
/** Small, dependency-free helpers shared by DutyCam server modules. */

const crypto = require('crypto');

function clamp(value, min, max) {
  if (typeof value !== 'number' || Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Normalises untrusted text: strips control characters and NUI markup
 * characters, collapses whitespace, trims and caps length.
 */
function sanitizeText(value, maxLength) {
  if (value === null || value === undefined) return '';
  let s = String(value);
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u2028\u2029]/g, ' ');
  s = s.replace(/[<>`]/g, '');
  s = s.replace(/~[a-zA-Z]~/g, ''); // GTA text formatting codes
  s = s.replace(/\^[0-9]/g, '');      // FiveM colour codes
  s = s.replace(/\s+/g, ' ').trim();
  if (typeof maxLength === 'number' && s.length > maxLength) s = s.slice(0, maxLength).trim();
  return s;
}

/** Fills {placeholders} from a map; unknown or empty placeholders become ''. */
function formatTemplate(template, values) {
  return String(template || '').replace(/\{([a-zA-Z0-9_]+)\}/g, (m, key) => {
    const v = values[key];
    return v === undefined || v === null ? '' : String(v);
  });
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Lua empty tables arrive from msgpack as [] — treat them as {} where an object is expected. */
function asObject(v) {
  if (isPlainObject(v)) return v;
  if (Array.isArray(v) && v.length === 0) return {};
  return null;
}

function asArray(v) {
  if (Array.isArray(v)) return v;
  if (isPlainObject(v) && Object.keys(v).length === 0) return [];
  return null;
}

function deepClone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

/** Crockford base32 random string (no I, L, O, U). */
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function randomCode(length) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += B32[bytes[i] & 31];
  return out;
}

/** Stable 7-digit serial derived from an identifier (camera IDs). */
function stableSerial(identifier, digits) {
  const n = digits || 7;
  const h = crypto.createHash('sha256').update(String(identifier)).digest();
  const num = h.readUInt32BE(0) % Math.pow(10, n);
  return String(num).padStart(n, '0');
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

/** GTA "joaat" hash (same as GetHashKey), returned as a signed 32-bit int like natives do. */
function joaat(input) {
  const s = String(input).toLowerCase();
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h + s.charCodeAt(i)) >>> 0;
    h = (h + (h << 10)) >>> 0;
    h = (h ^ (h >>> 6)) >>> 0;
  }
  h = (h + (h << 3)) >>> 0;
  h = (h ^ (h >>> 11)) >>> 0;
  h = (h + (h << 15)) >>> 0;
  return h | 0;
}

module.exports = {
  clamp, sanitizeText, formatTemplate, isPlainObject, asObject, asArray,
  deepClone, deepFreeze, randomCode, stableSerial, nowSeconds, joaat,
};
