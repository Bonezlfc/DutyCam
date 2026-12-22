'use strict';
/**
 * Officer identity resolution and profile validation (pure functions).
 */

const { sanitizeText, formatTemplate, stableSerial } = require('../lib/util');

/**
 * Validates an officer profile update against config and department rules.
 * @returns {{ ok: boolean, profile?: object, error?: string, example?: string }}
 */
function validateProfile(config, dept, input) {
  const I = config.Identity;
  if (!input || typeof input !== 'object') return { ok: false, error: 'invalid' };
  const name = sanitizeText(input.name, I.maxNameLength);
  const callsign = sanitizeText(input.callsign, I.maxCallsignLength).toUpperCase();
  const badge = sanitizeText(input.badge, I.maxBadgeLength).replace(/[^A-Za-z0-9\-]/g, '');
  if (callsign && dept && dept.callsign && dept.callsign.pattern) {
    let re;
    try { re = new RegExp(dept.callsign.pattern); } catch (e) { re = null; }
    if (re && !re.test(callsign)) return { ok: false, error: 'invalid_callsign', example: dept.callsign.example };
  }
  return { ok: true, profile: { name, callsign, badge } };
}

/**
 * Resolves the identity shown on overlays and stored with evidence.
 * @param {object} config
 * @param {object} player  registry entry (profile, integrations, fivemName, license, src)
 * @param {object|null} dept
 */
function resolveIdentity(config, player, dept) {
  const I = config.Identity;
  const ns = (player.integrations && player.integrations.nightshifts) || {};
  const profile = (player.stored && player.stored.profile) || player.profile || {};

  const nameCandidates = {
    profile: profile.name,
    nightshifts: ns.onShift ? (ns.nickName || ns.userName) : null,
    fivem: player.fivemName,
  };
  let name = '';
  let nameSource = null;
  for (const src of I.nameSources) {
    const v = sanitizeText(nameCandidates[src], I.maxNameLength);
    if (v) { name = v; nameSource = src; break; }
  }

  const callsignCandidates = {
    nightshifts: ns.onShift && ns.callsign && String(ns.callsign).toUpperCase() !== 'UNASSIGNED' ? ns.callsign : null,
    profile: profile.callsign,
  };
  let callsign = '';
  let callsignSource = null;
  for (const src of I.callsignSources) {
    const v = sanitizeText(callsignCandidates[src], I.maxCallsignLength);
    if (v) { callsign = v.toUpperCase(); callsignSource = src; break; }
  }

  const badge = sanitizeText(profile.badge, I.maxBadgeLength);
  const abbr = dept ? dept.abbreviation : '';
  const values = { abbr, callsign, badge, name, serial: stableSerial(player.license || String(player.src)) };
  let unitId = dept ? formatTemplate(dept.unitIdFormat, values).replace(/\s+/g, ' ').trim() : callsign;
  if (!unitId || unitId === abbr) unitId = callsign || `ID${player.src}`;
  const cameraId = formatTemplate(dept ? dept.cameraIdFormat : 'X{serial}', values).trim();

  const service = dept ? (config.ServiceTypes.find((s) => s.id === dept.serviceType) || { id: dept.serviceType, label: dept.serviceType }) : null;

  return {
    name,
    callsign,
    badge,
    unitId,
    cameraId,
    department: dept ? { id: dept.id, name: dept.name, abbreviation: dept.abbreviation, color: dept.color } : null,
    serviceType: service ? { id: service.id, label: service.label } : null,
    sources: { name: nameSource, callsign: callsignSource },
  };
}

module.exports = { validateProfile, resolveIdentity };
