'use strict';
/**
 * ACE-based permissions. FiveM ACE objects are hierarchical: granting
 * `dutycam` grants every `dutycam.*` node; `deny` entries win over allows.
 * Integrations (Night Shifts permission mapping) can add extra grants for a
 * player; those are checked with the same parent-prefix semantics.
 */

const NODES = Object.freeze({
  admin: 'dutycam.admin',
  use: 'dutycam.use',
  settings: 'dutycam.settings',
  recordStart: 'dutycam.record.start',
  recordStop: 'dutycam.record.stop',
  recordOverride: 'dutycam.record.override',
  duty: 'dutycam.duty',
  profileEdit: 'dutycam.profile.edit',
  department: (id) => `dutycam.department.${id}`,
});

function parents(node) {
  const parts = node.split('.');
  const out = [];
  for (let i = parts.length; i >= 1; i--) out.push(parts.slice(0, i).join('.'));
  return out;
}

/**
 * @param {object} o
 * @param {(src:number, node:string) => boolean} o.isAceAllowed  IsPlayerAceAllowed
 * @param {(src:number) => Iterable<string>} [o.extraGrants]       integration-provided nodes
 */
function createPermissions(o) {
  const ace = (src, node) => {
    try { return !!o.isAceAllowed(src, node); } catch (e) { return false; }
  };
  function hasExtra(src, node) {
    if (!o.extraGrants) return false;
    const grants = o.extraGrants(src);
    if (!grants) return false;
    const set = grants instanceof Set ? grants : new Set(grants);
    return parents(node).some((p) => set.has(p));
  }
  function has(src, node) {
    if (ace(src, node)) return true;
    if (node !== NODES.admin && ace(src, NODES.admin)) return true;
    return hasExtra(src, node);
  }
  function summary(src) {
    return {
      admin: has(src, NODES.admin),
      use: has(src, NODES.use),
      settings: has(src, NODES.settings),
      recordStart: has(src, NODES.recordStart),
      recordStop: has(src, NODES.recordStop),
      recordOverride: has(src, NODES.recordOverride),
      duty: has(src, NODES.duty),
      profileEdit: has(src, NODES.profileEdit),
    };
  }
  return { has, summary, NODES };
}

module.exports = { createPermissions, NODES, parents };
