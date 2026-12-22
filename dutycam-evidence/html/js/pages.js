/**
 * Incidents, audit log and storage pages.
 */
import { h, icon, debounce, formatBytes } from '../shared/dom.js';
import { rpc } from './api.js';
import { t, fmtDateTime, toast, toastError, loading, errorState, empty } from './ui.js';
import { actionLabel, detailText } from './viewer.js';
import { meter } from './dashboard.js';

// ── Incidents ─────────────────────────────────────────────────────────────

export function renderIncidents(app) {
  const root = h('div');
  const list = h('div');
  const search = h('input.dc-input', { type: 'search', placeholder: t('ui_incidents_search'), style: { maxWidth: '24rem' } });
  let seq = 0;
  async function load() {
    const my = ++seq;
    list.replaceChildren(loading());
    try {
      const r = await rpc('incidents', { text: search.value.trim() });
      if (my !== seq) return;
      if (!r.incidents.length) { list.replaceChildren(empty('link', t('ui_empty_incidents'))); return; }
      const head = h('tr', [t('ui_incident'), t('ui_department'), t('ui_incident_items'), t('ui_incident_officers'), t('ui_incident_first'), t('ui_incident_last')].map((c) => h('th', c)));
      list.replaceChildren(h('div.ev-panel.ev-panel--flush', h('table.ev-table', h('thead', head), h('tbody', r.incidents.map((g) => h('tr', { on: { click: () => app.go('library', { incident: g.id }) } },
        h('td', h('div.ev-cell-main', h('b.dc-mono', g.id), g.label ? h('span.ev-cell-sub', g.label) : null)),
        h('td', g.departments.join(', ')),
        h('td.dc-mono', String(g.items)),
        h('td', g.officers.slice(0, 4).join(', ') + (g.officers.length > 4 ? ` +${g.officers.length - 4}` : '')),
        h('td', fmtDateTime(g.first)),
        h('td', fmtDateTime(g.last))))))));
    } catch (e) { if (my === seq) list.replaceChildren(errorState(e, load)); }
  }
  search.addEventListener('input', debounce(load, 280));
  root.append(h('div.ev-filters', search), list);
  load();
  return { el: root, refresh: load };
}

// ── Audit log ─────────────────────────────────────────────────────────────

const AUDIT_ACTIONS = ['evidence.created', 'capture.started', 'capture.error', 'evidence.finalized', 'evidence.viewed', 'evidence.played', 'evidence.edited',
  'evidence.tagged', 'note.added', 'note.edited', 'note.deleted', 'bookmark.added', 'bookmark.deleted', 'evidence.flags', 'evidence.archived',
  'evidence.unarchived', 'evidence.trashed', 'evidence.restored', 'evidence.purged', 'evidence.shared', 'evidence.imported', 'integrity.audit',
  'integrity.item', 'integrity.media'];

export function renderAudit(app) {
  const root = h('div');
  const out = h('div');
  const chain = h('div.ev-chain');
  const action = h('select.dc-select', [h('option', { value: '' }, t('ui_audit_all_actions'))].concat(AUDIT_ACTIONS.map((a) => h('option', { value: a }, actionLabel(a)))));
  const actor = h('input.dc-input', { type: 'search', placeholder: t('ui_audit_actor') });
  const evid = h('input.dc-input.dc-mono', { type: 'search', placeholder: t('ui_audit_evidence') });
  const verifyBtn = h('button.dc-btn', { type: 'button' }, icon('shield'), t('ui_audit_verify_chain'));
  let seq = 0;

  async function load() {
    const my = ++seq;
    out.replaceChildren(loading());
    try {
      const r = await rpc('audit', { action: action.value || null, actor: actor.value.trim() || null, evidenceId: evid.value.trim().toUpperCase() || null });
      if (my !== seq) return;
      if (!r.entries.length) { out.replaceChildren(empty('history', t('ui_empty_audit'))); return; }
      const head = h('tr', [t('ui_audit_seq'), t('ui_audit_time'), t('ui_audit_action'), t('ui_audit_actor_col'), t('ui_audit_item'), t('ui_audit_detail')].map((c) => h('th', c)));
      out.replaceChildren(h('div.ev-panel.ev-panel--flush', h('table.ev-table', h('thead', head), h('tbody', r.entries.map((e) => h('tr', { on: { click: () => { if (e.evidenceId) app.open(e.evidenceId); } } },
        h('td.dc-mono', String(e.seq)),
        h('td.ev-nowrap', fmtDateTime(e.at)),
        h('td', actionLabel(e.action)),
        h('td', h('div.ev-cell-main', h('span', e.actor.type === 'system' ? t('ui_actor_system') : e.actor.name || '—'), e.actor.license ? h('span.ev-cell-sub.dc-mono', e.actor.license) : null)),
        h('td.dc-mono', e.evidenceId || '—'),
        h('td', h('div.ev-audit-detail', detailText(e.action, e.detail)))))))));
    } catch (e) { if (my === seq) out.replaceChildren(errorState(e, load)); }
  }

  verifyBtn.addEventListener('click', async () => {
    verifyBtn.disabled = true;
    chain.replaceChildren(h('div.ev-spinner'));
    try {
      const r = await rpc('verify', { scope: 'audit' });
      chain.replaceChildren(r.ok
        ? h('span.dc-badge.dc-badge--ok', icon('check'), t('ui_audit_chain_ok', { n: r.entries }))
        : h('span.dc-badge.dc-badge--rec', icon('error'), t('ui_audit_chain_bad', { seq: r.problem ? r.problem.seq : '?', reason: r.problem ? r.problem.reason : '?' })));
    } catch (e) { chain.replaceChildren(); toastError(e); }
    verifyBtn.disabled = false;
  });

  const reload = debounce(load, 300);
  action.addEventListener('change', load);
  actor.addEventListener('input', reload);
  evid.addEventListener('input', reload);
  root.append(h('div.ev-filters', action, actor, evid, h('span.ev-filters__grow'), chain, verifyBtn), out);
  load();
  return { el: root, refresh: load };
}

// ── Storage ───────────────────────────────────────────────────────────────

function sizeList(map) {
  const rows = Object.entries(map).sort((a, b) => b[1].size - a[1].size);
  if (!rows.length) return h('div.dc-faint', t('ui_none'));
  return h('ul.ev-list', rows.map(([k, v]) => h('li', h('span', `${k} · ${v.count}`), h('span', formatBytes(v.size)))));
}

export function renderStorage(app, can) {
  const root = h('div', loading());
  let timer = null;

  async function load() {
    let s;
    try { s = await rpc('storage'); } catch (e) { root.replaceChildren(errorState(e, load)); return; }
    const R = s.retention;
    const policy = R.enabled === false
      ? h('div.dc-faint', t('ui_retention_off'))
      : h('ul.ev-list',
        [['ui_retention_archive', R.archiveAfterDays], ['ui_retention_trash', R.trashAfterDays], ['ui_retention_purge', R.purgeTrashAfterDays]]
          .map(([k, n]) => h('li', h('span', t(k)), h('span', n ? t('ui_days', { n }) : t('ui_retention_never')))));

    const job = h('div.ev-chain');
    const verifyBtn = can.audit ? h('button.dc-btn', { type: 'button' }, icon('shield'), t('ui_verify_media')) : null;
    const showJob = (j) => {
      if (!j) return;
      if (j.running) job.replaceChildren(h('div.ev-spinner'), h('span', t('ui_verify_progress', { done: j.done, total: j.total })));
      else if (j.finishedAt) job.replaceChildren(j.problems.length
        ? h('span.dc-badge.dc-badge--rec', icon('error'), t('ui_verify_done_bad', { n: j.problems.length, total: j.total }))
        : h('span.dc-badge.dc-badge--ok', icon('check'), t('ui_verify_done_ok', { total: j.total })),
      ...j.problems.slice(0, 10).map((p) => h('button.dc-btn.dc-btn--sm', { type: 'button', on: { click: () => app.open(p.id) } }, h('span.dc-mono', p.id), ` · ${p.reason}`)));
      if (j.running) { clearTimeout(timer); timer = setTimeout(poll, 1200); }
    };
    const poll = async () => { if (!root.isConnected) return; try { showJob((await rpc('verify', { scope: 'status' })).job); } catch (e) { /* ignore */ } };
    if (verifyBtn) {
      verifyBtn.addEventListener('click', async () => {
        try { showJob((await rpc('verify', { scope: 'media' })).job); toast(t('ui_verify_media'), 'info', 1600); } catch (e) { toastError(e); }
      });
      poll();
    }

    root.replaceChildren(
      h('div.ev-three',
        h('div.ev-panel', h('h4.dc-section-title', t('ui_storage_used')), h('div.ev-big', formatBytes(s.used)), meter(s.used, s.quota, s.warnAtPercent)),
        h('div.ev-panel', h('h4.dc-section-title', t('ui_storage_items')), h('div.ev-big', String(s.items)),
          h('ul.ev-list', { style: { marginTop: 'var(--dc-s3)' } },
            h('li', h('span', t('ui_storage_archived')), h('span', `${s.archived.count} · ${formatBytes(s.archived.size)}`)),
            h('li', h('span', t('ui_storage_trash')), h('span', `${s.trash.count} · ${formatBytes(s.trash.size)}`)),
            h('li', h('span', t('ui_storage_oldest')), h('span', s.oldest ? fmtDateTime(s.oldest) : t('ui_none'))))),
        h('div.ev-panel', h('h4.dc-section-title', t('ui_storage_disk_free')), h('div.ev-big', s.disk ? formatBytes(s.disk.free) : t('ui_none')),
          h('ul.ev-list', { style: { marginTop: 'var(--dc-s3)' } },
            h('li', h('span', t('ui_storage_max_file')), h('span', formatBytes(s.maxFileSize))),
            h('li', h('span', t('ui_storage_quota')), h('span', s.quota ? formatBytes(s.quota) : t('ui_storage_unlimited'))),
            s.officerQuota ? h('li', h('span', `${t('ui_officer')} · ${t('ui_storage_quota')}`), h('span', formatBytes(s.officerQuota))) : null),
          s.root ? h('div.ev-hash', { style: { marginTop: 'var(--dc-s3)' } }, s.root) : null)),
      h('div.ev-two',
        h('div.ev-panel', h('h4.dc-section-title', t('ui_storage_by_department')), sizeList(s.byDepartment)),
        h('div.ev-panel', h('h4.dc-section-title', t('ui_storage_top_officers')),
          s.topOfficers.length ? h('ul.ev-list', s.topOfficers.map((o) => h('li', h('span', `${o.name} · ${o.count}`), h('span', formatBytes(o.size))))) : h('div.dc-faint', t('ui_none')))),
      h('div.ev-two',
        h('div.ev-panel', h('h4.dc-section-title', t('ui_storage_retention')), policy, h('p.dc-faint', { style: { fontSize: 'var(--dc-text-xs)', margin: 'var(--dc-s3) 0 0' } }, t('ui_retention_hold_note'))),
        h('div.ev-panel', h('h4.dc-section-title', t('ui_storage_status')),
          h('ul.ev-list', Object.entries(s.byStatus).map(([k, v]) => h('li', h('span', t(`status_${k}`)), h('span', String(v))))))),
      h('div.ev-panel', h('h4.dc-section-title', t('ui_storage_uploads')),
        s.uploads.length ? h('ul.ev-list', s.uploads.map((u) => h('li', h('span.dc-mono', u.id), h('span', `${formatBytes(u.bytes)} · ${u.chunks} · ${u.transport || '—'}`)))) : h('div.dc-faint', t('ui_storage_no_uploads'))),
      verifyBtn ? h('div.ev-panel', h('div.ev-chain', verifyBtn, job)) : null);
  }

  load();
  return { el: root, refresh: load, destroy: () => clearTimeout(timer) };
}
