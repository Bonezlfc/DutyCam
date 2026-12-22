'use strict';
/**
 * Duty resolution. Several sources may each say a player is on duty
 * (DutyCam's own duty, ERS shift, Night Shifts shift, other resources via
 * the API). The player is on duty when ANY enabled source says so; the
 * department comes from the highest-priority source that provides one.
 */

const PRIORITY = ['dutycam', 'nightshifts', 'ers', 'api'];

/**
 * @param {object} config normalised config
 * @param {object} sources map of source -> null | { departmentId, at, detail }
 * @returns {{ onDuty: boolean, departmentId: string|null, source: string|null, sources: string[] }}
 */
function resolveDuty(config, sources) {
  const enabled = config.Duty.sources;
  const active = PRIORITY.filter((s) => enabled[s] && sources && sources[s]);
  if (!active.length) return { onDuty: false, departmentId: null, source: null, sources: [] };
  let departmentId = null;
  let source = active[0];
  for (const s of active) {
    if (sources[s].departmentId) { departmentId = sources[s].departmentId; source = s; break; }
  }
  if (!departmentId) departmentId = config.Duty.defaultDepartment || null;
  return { onDuty: true, departmentId, source, sources: active };
}

module.exports = { resolveDuty, PRIORITY };
