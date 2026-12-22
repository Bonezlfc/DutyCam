/**
 * Library, archive and trash: one searchable, filterable evidence list with
 * a grid (thumbnails) and a list (table) layout.
 */
import { h, icon, debounce, formatDuration, formatBytes } from '../shared/dom.js';
import { rpc } from './api.js';
import {
  ctx, t, has, fmtDateTime, fmtRelative, statusBadge, deptChip, officerLine, triggerLabel,
  loading, errorState, empty, dayStart,
} from './ui.js';

// Layout and filters survive navigation while the platform is open.
const memory = { layout: 'grid', filters: {} };

function thumb(item) {
  const box = h('div.ev-thumb');
  if (item.thumb) box.append(h('img', { src: item.thumb, alt: '', loading: 'lazy', decoding: 'async' }));
  else box.append(h('div.ev-thumb__none', icon(item.status === 'recording' ? 'record' : item.external ? 'external' : item.hasVideo ? 'film' : 'camera'),
    item.status === 'recording' ? null : item.external ? t('ui_external_video') : item.hasVideo ? null : t('ui_no_video')));
  box.append(h('div.ev-thumb__tl', statusBadge(item.status)));
  const flags = h('div.ev-thumb__tr');
  if (item.flags && item.flags.legalHold) flags.append(h('span.ev-flagicon.ev-flagicon--hold', { title: t('ui_legal_hold') }, icon('shield')));
  if (item.flags && item.flags.flagged) flags.append(h('span.ev-flagicon', { title: t('ui_flagged') }, icon('flag')));
  if (item.archived) flags.append(h('span.ev-flagicon', { title: t('ui_archived'), style: { color: 'var(--dc-text-2)' } }, icon('archive')));
  box.append(flags);
  if (item.durationMs) box.append(h('div.ev-thumb__br', h('span.ev-duration', formatDuration(item.durationMs))));
  return box;
}

export function card(item, open) {
  const title = item.title || (item.incident ? `${item.incident.id}${item.incident.label ? ` · ${item.incident.label}` : ''}` : triggerLabel(item.startTrigger, item.startLabel));
  return h('button.ev-card', { type: 'button', on: { click: () => open(item.id) }, 'aria-label': `${item.id} ${title}` },
    thumb(item),
    h('div.ev-card__body',
      h('div.ev-card__id', item.id, item.segment > 1 ? h('span.dc-badge', t('ui_part', { n: item.segment })) : null, item.mine ? h('span.ev-mine', '•') : null),
      h('div.ev-card__title', title),
      h('div.ev-card__meta', deptChip(item.department), h('span', officerLine(item.officer))),
      h('div.ev-card__meta.dc-faint', h('span', fmtDateTime(item.startedAt)), item.deleted ? h('span', `· ${t('ui_in_trash')}`) : null)));
}

function table(items, open) {
  const head = h('tr', ['', t('ui_col_evidence'), t('ui_col_officer'), t('ui_col_when'), t('ui_col_length'), t('ui_col_trigger'), t('ui_col_status')].map((c) => h('th', c)));
  const rows = items.map((it) => h('tr', { on: { click: () => open(it.id) }, tabindex: '0', onkeydown: (ev) => { if (ev.key === 'Enter') open(it.id); } },
    h('td', h('div.ev-mini-thumb', it.thumb ? h('img', { src: it.thumb, alt: '' }) : icon(it.hasVideo ? 'film' : 'camera'))),
    h('td', h('div.ev-cell-main', h('b.dc-mono', it.id), h('span.ev-cell-sub', it.title || (it.incident ? it.incident.id : '')))),
    h('td', h('div.ev-cell-main', h('span', officerLine(it.officer)), h('span.ev-cell-sub', deptChip(it.department)))),
    h('td.ev-nowrap', h('div.ev-cell-main', h('span', fmtDateTime(it.startedAt)), h('span.ev-cell-sub', fmtRelative(it.startedAt)))),
    h('td.dc-mono', formatDuration(it.durationMs)),
    h('td', triggerLabel(it.startTrigger, it.startLabel)),
    h('td', h('div.ev-tags', statusBadge(it.status), it.flags.legalHold ? h('span.dc-badge.dc-badge--info', t('ui_legal_hold')) : null, it.flags.flagged ? h('span.dc-badge.dc-badge--warn', t('ui_flagged')) : null))));
  return h('div.ev-panel.ev-panel--flush', h('table.ev-table', h('thead', head), h('tbody', rows)));
}

function select(options, value, onChange, label) {
  const s = h('select.dc-select', { 'aria-label': label }, options.map(([v, l]) => h('option', { value: v, selected: v === (value || '') }, l)));
  s.addEventListener('change', () => onChange(s.value || null));
  return s;
}

function dateInput(value, onChange, label) {
  const i = h('input.dc-input', { type: 'date', 'aria-label': label, title: label });
  if (value) i.value = value;
  i.addEventListener('change', () => onChange(i.value || null));
  return i;
}

/**
 * @param {object} app  shell API (open, go, setTitle)
 * @param {object} p    { view: 'library'|'archive'|'trash', text?, incident?, mine?, flagged?, status? }
 */
export function renderLibrary(app, p) {
  const view = p.view || 'library';
  const key = `${view}`;
  const f = Object.assign({ sort: 'newest', page: 1 }, memory.filters[key] || {});
  for (const k of ['text', 'incident', 'mine', 'flagged', 'status']) if (p[k] !== undefined) f[k] = p[k];
  if (p.text !== undefined || p.incident !== undefined || p.mine !== undefined || p.flagged !== undefined || p.status !== undefined) f.page = 1;
  memory.filters[key] = f;

  const root = h('div');
  const results = h('div');
  const resultbar = h('div.ev-resultbar');
  const init = ctx.init;

  const apply = (patch) => { Object.assign(f, patch, patch.page ? {} : { page: 1 }); load(); };

  const search = h('input.dc-input', { type: 'search', placeholder: t('ui_search_placeholder'), value: f.text || '', 'aria-label': t('ui_search_placeholder'), style: { minWidth: '16rem' } });
  const onSearch = debounce(() => apply({ text: search.value.trim() || null }), 280);
  search.addEventListener('input', onSearch);

  const toggle = (k, label, ic) => {
    const b = h('button.ev-chip', { type: 'button', 'aria-pressed': String(!!f[k]) }, icon(ic), label);
    b.addEventListener('click', () => { b.setAttribute('aria-pressed', String(!f[k])); apply({ [k]: !f[k] }); });
    return b;
  };

  const layoutSeg = h('div.dc-seg', { role: 'group' },
    ['grid', 'list'].map((l) => {
      const b = h('button', { type: 'button', 'aria-pressed': String(memory.layout === l), title: t(`ui_view_${l}`) }, icon(l));
      b.addEventListener('click', () => { memory.layout = l; for (const x of layoutSeg.children) x.setAttribute('aria-pressed', String(x === b)); draw(); });
      return b;
    }));

  const deps = [['', t('ui_filter_all_departments')]].concat((init.departments || []).filter((d) => !init.me.departments.length || init.me.departments.includes(d.id) || has('view.all')).map((d) => [d.id, `${d.abbreviation} · ${d.name}`]));
  const statuses = [['', t('ui_filter_all_statuses')]].concat(['available', 'recording', 'processing', 'recovered', 'capture_failed', 'upload_failed', 'metadata_only', 'imported'].map((s) => [s, t(`status_${s}`)]));
  // The core's list normally includes 'manual'; it is added here only for when the core is not running.
  const known = (init.triggers || []).map((tr) => [tr.id, tr.label]);
  const triggers = [['', t('ui_filter_all_triggers')]]
    .concat(known.some(([id]) => id === 'manual') ? [] : [['manual', triggerLabel('manual')]], known);
  const classes = [['', t('ui_filter_all_classifications')]].concat((init.config.classifications || []).map((c) => [c.id, c.label]));
  const sorts = ['newest', 'oldest', 'longest', 'largest', 'officer'].map((s) => [s, t(`ui_sort_${s}`)]);

  const filters = h('div.ev-filters',
    search,
    deps.length > 2 ? select(deps, f.department, (v) => apply({ department: v }), t('ui_filter_all_departments')) : null,
    select(statuses, f.status, (v) => apply({ status: v }), t('ui_filter_all_statuses')),
    select(triggers, f.trigger, (v) => apply({ trigger: v }), t('ui_filter_all_triggers')),
    select(classes, f.classification, (v) => apply({ classification: v }), t('ui_filter_all_classifications')),
    dateInput(f.fromDay, (v) => apply({ fromDay: v, from: dayStart(v) }), t('ui_filter_from')),
    dateInput(f.toDay, (v) => apply({ toDay: v, to: v ? dayStart(v) + 86400000 - 1 : null }), t('ui_filter_to')),
    toggle('mine', t('ui_filter_mine'), 'user'),
    toggle('flagged', t('ui_filter_flagged'), 'flag'),
    h('span.ev-filters__grow'),
    select(sorts, f.sort, (v) => apply({ sort: v }), t('ui_sort_newest')),
    layoutSeg);

  root.append(filters);
  if (f.incident) {
    root.append(h('div.ev-filters', h('button.ev-chip.ev-chip--active', { type: 'button', on: { click: () => apply({ incident: null }) } },
      icon('link'), t('ui_filter_incident', { id: f.incident }), icon('close'))));
  }
  root.append(resultbar, results);

  let last = null;
  let seq = 0;

  function draw() {
    results.replaceChildren();
    if (!last) return;
    if (!last.items.length) {
      const msg = view === 'trash' ? t('ui_empty_trash') : view === 'archive' ? t('ui_empty_archive') : t('ui_empty_library');
      results.append(empty(view === 'trash' ? 'trash' : view === 'archive' ? 'archive' : 'film', msg, view === 'library' ? t('ui_empty_library_hint') : null));
      return;
    }
    results.append(memory.layout === 'list' ? table(last.items, app.open) : h('div.ev-grid', last.items.map((it) => card(it, app.open))));
    if (last.pages > 1) {
      results.append(h('div.ev-pager',
        h('button.dc-btn.dc-btn--sm', { type: 'button', disabled: last.page <= 1, on: { click: () => apply({ page: last.page - 1 }) } }, icon('chevronLeft'), t('ui_prev')),
        h('span', t('ui_page', { page: last.page, pages: last.pages })),
        h('button.dc-btn.dc-btn--sm', { type: 'button', disabled: last.page >= last.pages, on: { click: () => apply({ page: last.page + 1 }) } }, t('ui_next'), icon('chevronRight'))));
    }
  }

  async function load() {
    const my = ++seq;
    results.replaceChildren(loading());
    try {
      const q = Object.assign({}, f, { view });
      delete q.fromDay; delete q.toDay;
      const r = await rpc('list', q);
      if (my !== seq) return;
      last = r;
      resultbar.replaceChildren(
        h('span', r.total === 1 ? t('ui_results_one') : t('ui_results', { n: r.total })),
        r.items.length ? h('span', formatBytes(r.items.reduce((a, b) => a + (b.size || 0), 0)), ' · ', t('ui_page', { page: r.page, pages: r.pages })) : h('span'));
      draw();
      app.setCount(view, r.total);
    } catch (e) {
      if (my !== seq) return;
      results.replaceChildren(errorState(e, load));
    }
  }

  load();
  return { el: root, refresh: load, focusSearch: () => search.focus() };
}
