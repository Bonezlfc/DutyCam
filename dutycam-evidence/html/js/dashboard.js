/**
 * Dashboard: what happened recently and what needs attention.
 */
import { h, icon, formatBytes } from '../shared/dom.js';
import { rpc } from './api.js';
import { t, statusReasonText, fmtRelative, loading, errorState, empty } from './ui.js';
import { card } from './library.js';

function stat(label, value, ic, cls, onClick) {
  return h(`button.ev-stat${cls ? `.${cls}` : ''}`, { type: 'button', on: { click: onClick } },
    h('span.ev-stat__label', icon(ic), label), h('span.ev-stat__value', String(value)));
}

function bars(map) {
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const max = Math.max(1, ...entries.map((e) => e[1]));
  return h('div.ev-bars', entries.map(([k, v]) => h('div.ev-bar',
    h('span.ev-bar__label', k), h('div.ev-bar__track', h('div.ev-bar__fill', { style: { width: `${(v / max) * 100}%` } })), h('span.ev-bar__value', String(v)))));
}

export function meter(used, quota, warnAt) {
  const pct = quota > 0 ? Math.min(100, (used / quota) * 100) : 0;
  const level = quota > 0 && pct >= 100 ? 'full' : quota > 0 && pct >= warnAt ? 'warn' : 'ok';
  return h('div.ev-meter',
    h('div.ev-meter__row', h('span', `${t('ui_storage_used')}: ${formatBytes(used)}`), h('span', quota > 0 ? `${Math.round(pct)}% · ${formatBytes(quota)}` : t('ui_storage_unlimited'))),
    h('div.ev-meter__track', h('div.ev-meter__fill', { dataset: { level }, style: { width: `${quota > 0 ? pct : 0}%` } })));
}

export function renderDashboard(app) {
  const root = h('div', loading());

  async function load() {
    root.replaceChildren(loading());
    let d;
    try { d = await rpc('dashboard'); } catch (e) { root.replaceChildren(errorState(e, load)); return; }
    const recent = d.recent.length
      ? h('div.ev-grid', d.recent.map((it) => card(it, app.open)))
      : empty('film', t('ui_empty_recent'));
    const attention = d.needsAttention.length
      ? h('div.ev-attn', d.needsAttention.map((it) => h('button.ev-attn__item', { type: 'button', on: { click: () => app.open(it.id) } },
        icon('alert'), h('div.ev-attn__text', h('b.dc-mono', `${it.id} · ${t(`status_${it.status}`)}`), h('span', `${statusReasonText(it.statusReason)} · ${fmtRelative(it.startedAt)}`)))))
      : h('div.dc-faint', { style: { fontSize: 'var(--dc-text-sm)' } }, t('ui_empty_attention'));

    const side = h('div.ev-dash__side',
      h('div.ev-panel', h('div.ev-section-head', h('h2', t('ui_dash_attention'))), attention),
      Object.keys(d.byDepartment).length ? h('div.ev-panel', h('div.ev-section-head', h('h2', t('ui_dash_by_department'))), bars(d.byDepartment)) : null,
      d.storage ? h('div.ev-panel', h('div.ev-section-head', h('h2', t('ui_dash_storage')),
        h('button.dc-btn.dc-btn--ghost.dc-btn--sm', { type: 'button', on: { click: () => app.go('storage') } }, t('ui_view_all'))),
      meter(d.storage.used, d.storage.quota, d.storage.warnAtPercent)) : null);

    root.replaceChildren(
      h('div.ev-stats',
        stat(t('ui_dash_total'), d.total, 'film', null, () => app.go('library', {})),
        stat(t('ui_dash_today'), d.today, 'clock', null, () => app.go('library', {})),
        stat(t('ui_dash_recording'), d.recordingNow, 'record', d.recordingNow ? 'ev-stat--rec' : null, () => app.go('library', { status: 'recording' })),
        stat(t('ui_dash_mine'), d.mine, 'user', 'ev-stat--accent', () => app.go('library', { mine: true })),
        stat(t('ui_dash_flagged'), d.flagged, 'flag', null, () => app.go('library', { flagged: true }))),
      h('div.ev-dash',
        h('div', h('div.ev-section-head', h('h2', t('ui_dash_recent')),
          h('button.dc-btn.dc-btn--ghost.dc-btn--sm', { type: 'button', on: { click: () => app.go('library', {}) } }, t('ui_view_all'), icon('chevronRight'))), recent),
        side));
  }

  load();
  return { el: root, refresh: load };
}
