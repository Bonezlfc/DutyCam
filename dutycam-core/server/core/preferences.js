'use strict';
/**
 * Player preferences: validation of player-submitted changes and computation
 * of the effective values (enforced settings + department/profile defaults).
 * Stored prefs contain only keys the player changed.
 */

const { clamp } = require('../lib/util');

const SIMPLE_BOOL = ['overlayVisible', 'powerSounds', 'recordSounds', 'ownBeep', 'hearOtherCues', 'hearOtherBeeps'];
const RANGES = ['scale', 'offsetX', 'offsetY', 'volume'];
const OPTIONS = ['profile', 'position', 'dateFormat', 'timeFormat', 'timezone'];

/**
 * Validates a partial preference update from a player.
 * @returns {{ changes: object, rejected: string[] }}
 */
function validateUpdate(config, triggers, pid, update) {
  const P = config.Preferences;
  const changes = {};
  const rejected = [];
  if (!update || typeof update !== 'object') return { changes, rejected: ['*'] };
  for (const key of Object.keys(update)) {
    const v = update[key];
    if (SIMPLE_BOOL.includes(key)) {
      if (P[key].locked || typeof v !== 'boolean') rejected.push(key); else changes[key] = v;
    } else if (RANGES.includes(key)) {
      if (P[key].locked || typeof v !== 'number' || !Number.isFinite(v)) rejected.push(key);
      else changes[key] = Math.round(clamp(v, P[key].min, P[key].max) * 10) / 10;
    } else if (OPTIONS.includes(key)) {
      if (P[key].locked || typeof v !== 'string' || !P[key].options.includes(v)) rejected.push(key); else changes[key] = v;
    } else if (key === 'show') {
      if (!v || typeof v !== 'object') { rejected.push('show'); continue; }
      const show = {};
      for (const f of Object.keys(v)) {
        if (!P.show[f] || P.show[f].locked || typeof v[f] !== 'boolean') rejected.push(`show.${f}`); else show[f] = v[f];
      }
      if (Object.keys(show).length) changes.show = show;
    } else if (key === 'triggers') {
      if (!v || typeof v !== 'object') { rejected.push('triggers'); continue; }
      const t = {};
      for (const id of Object.keys(v)) {
        const def = triggers.base(id);
        if (!def || !def.playerCanDisable || typeof v[id] !== 'boolean') rejected.push(`triggers.${id}`); else t[id] = v[id];
      }
      if (Object.keys(t).length) changes.triggers = t;
    } else {
      rejected.push(key);
    }
  }
  return { changes, rejected };
}

/** Merges validated changes into stored prefs. */
function applyChanges(stored, changes) {
  const out = Object.assign({}, stored || {});
  for (const k of Object.keys(changes)) {
    if (k === 'show' || k === 'triggers') out[k] = Object.assign({}, out[k] || {}, changes[k]);
    else out[k] = changes[k];
  }
  return out;
}

/**
 * Effective preferences for a player in a department.
 * Locked settings always use the server default.
 */
function effective(config, stored, dept) {
  const P = config.Preferences;
  const s = stored || {};
  const pick = (key) => (P[key].locked || s[key] === undefined ? P[key].default : s[key]);
  const out = {};
  for (const k of SIMPLE_BOOL.concat(RANGES)) out[k] = pick(k);
  for (const k of RANGES) out[k] = clamp(out[k], P[k].min, P[k].max);

  const allowedProfiles = dept ? dept.profiles : Object.keys(config.Profiles);
  const deptDefault = dept ? dept.defaultProfile : allowedProfiles[0];
  let profile = pick('profile');
  if (profile === 'department' || !allowedProfiles.includes(profile) || !config.Profiles[profile]) profile = deptDefault;
  if (!config.Profiles[profile]) profile = Object.keys(config.Profiles)[0];
  out.profile = profile;
  const prof = config.Profiles[profile];

  let position = pick('position');
  if (position === 'profile' || !prof.positions.includes(position)) position = prof.defaultPosition;
  out.position = position;

  const df = pick('dateFormat');
  out.dateFormat = df === 'profile' ? prof.dateFormat : df;
  const tf = pick('timeFormat');
  out.timeFormat = tf === 'profile' ? prof.timeFormat : tf;
  out.timezone = pick('timezone');

  out.show = {};
  for (const f of Object.keys(P.show)) {
    const def = P.show[f];
    out.show[f] = def.locked || !s.show || s.show[f] === undefined ? def.default : s.show[f];
  }
  out.triggers = Object.assign({}, s.triggers || {});
  return out;
}

/** Lock map for the settings UI. */
function locks(config) {
  const P = config.Preferences;
  const out = {};
  for (const k of SIMPLE_BOOL.concat(RANGES, OPTIONS)) out[k] = !!P[k].locked;
  out.show = {};
  for (const f of Object.keys(P.show)) out.show[f] = !!P.show[f].locked;
  return out;
}

module.exports = { validateUpdate, applyChanges, effective, locks };
