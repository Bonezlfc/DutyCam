'use strict';
/**
 * Evidence access control. The server decides everything; the UI only hides
 * what a player cannot use.
 *
 * A permission (short name, e.g. 'view.department') is granted when any of:
 *   - ACE `dutycam.evidence.<name>` (or a parent, ACE is hierarchical),
 *   - `dutycam.evidence.admin`,
 *   - dutycam-core says the player has the node (covers `dutycam.admin` and
 *     core's Night Shifts permission mapping),
 *   - the player is on duty and the name is in Config.Access.onDutyGrants.
 * Officers with recordings of their own may always view those when
 * Config.Access.ownAlwaysVisible is true.
 */

const PERMS = ['access', 'view.own', 'view.department', 'view.all', 'annotate', 'edit', 'export', 'flag',
  'archive', 'delete', 'restore', 'purge', 'identifiers', 'audit', 'storage', 'admin'];

const node = (name) => `dutycam.evidence.${name}`;

/**
 * @param {object} o
 * @param {object} o.config            validated evidence config
 * @param {(src:number, node:string) => boolean} o.isAceAllowed
 * @param {() => object|null} o.core    adapter: { available(), hasPermission(src,node), context(src), departments() }
 */
function createAccess(o) {
  const cfg = o.config.Access;
  const ace = (src, n) => { try { return !!o.isAceAllowed(src, n); } catch (e) { return false; } };

  /** Resolves every permission for a player once per request. */
  function resolve(src, ownsAny) {
    const core = o.core();
    const ctx = core && core.available() ? core.context(src) : null;
    const coreHas = (n) => !!(core && core.available() && core.hasPermission(src, n));
    const granted = new Set();
    const admin = ace(src, node('admin')) || coreHas(node('admin'));
    for (const p of PERMS) {
      if (admin || ace(src, node(p)) || coreHas(node(p))) granted.add(p);
    }
    if (ctx && ctx.duty && ctx.duty.onDuty) for (const p of cfg.onDutyGrants) granted.add(p);
    if (cfg.ownAlwaysVisible && ownsAny) { granted.add('access'); granted.add('view.own'); }
    if (granted.has('admin')) PERMS.forEach((p) => granted.add(p));
    if (granted.has('view.all')) { granted.add('view.department'); granted.add('view.own'); }
    if (granted.has('view.department')) granted.add('view.own');

    // Departments counted as "yours" for view.department.
    const departments = new Set();
    if (ctx && core) {
      if (cfg.departmentScope === 'current') {
        if (ctx.duty && ctx.duty.onDuty && ctx.duty.departmentId) departments.add(ctx.duty.departmentId);
      } else {
        for (const d of core.departments()) if (d.permission && core.hasPermission(src, d.permission)) departments.add(d.id);
        if (ctx.duty && ctx.duty.departmentId) departments.add(ctx.duty.departmentId);
      }
      // A department may also see other departments' evidence (departments.lua
      // → evidence.viewDepartments), e.g. fire supervisors reviewing EMS calls.
      const byId = new Map(core.departments().map((d) => [d.id, d]));
      for (const id of [...departments]) {
        const d = byId.get(id);
        const extra = d && d.evidence && Array.isArray(d.evidence.viewDepartments) ? d.evidence.viewDepartments : [];
        for (const v of extra) if (typeof v === 'string') departments.add(v);
      }
    }
    return {
      src,
      license: ctx ? ctx.license : (o.licenseOf ? o.licenseOf(src) : null),
      name: ctx && ctx.identity ? ctx.identity.name : (o.nameOf ? o.nameOf(src) : `Player ${src}`),
      context: ctx,
      has: (p) => granted.has(p),
      list: () => [...granted].sort(),
      departments,
      /** Visibility of one item (summary or record). */
      canView(item) {
        if (granted.has('view.all')) return true;
        const officerLicense = item.officer ? item.officer.license : null;
        const mine = !!(officerLicense && this.license && officerLicense === this.license);
        if (mine && granted.has('view.own')) return true;
        if (granted.has('view.department') && item.department && departments.has(item.department.id)) return true;
        return false;
      },
    };
  }

  return { resolve, PERMS, node };
}

module.exports = { createAccess, PERMS };
