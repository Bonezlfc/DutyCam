/**
 * DutyCam Evidence NUI entry: the platform shell (navigation, header,
 * routing) and the hidden capture engine.
 */
import { h, icon, brandMark, brandLogo } from '../shared/dom.js';
import { onMessage, post, inGame } from '../shared/nui.js';
import { rpc, devMode, setGameBase } from './api.js';
import { ctx, setInit, t, has, closeModal, modalOpen, loading, errorState } from './ui.js';
import { renderDashboard } from './dashboard.js';
import { renderLibrary } from './library.js';
import { renderViewer } from './viewer.js';
import { renderIncidents, renderAudit, renderStorage } from './pages.js';
import { initCapture } from './capture/engine.js';

const NAV = [
  { group: null, items: [
    { id: 'dashboard', icon: 'dashboard', label: 'ui_nav_dashboard', allowed: () => true },
    { id: 'library', icon: 'film', label: 'ui_nav_library', allowed: () => true },
    { id: 'incidents', icon: 'link', label: 'ui_nav_incidents', allowed: () => true },
    { id: 'archive', icon: 'archive', label: 'ui_nav_archive', allowed: () => true },
    { id: 'trash', icon: 'trash', label: 'ui_nav_trash', allowed: () => has('delete') || has('restore') || has('purge') },
  ] },
  { group: 'Administration', items: [
    { id: 'audit', icon: 'history', label: 'ui_nav_audit', allowed: () => has('audit') },
    { id: 'storage', icon: 'storage', label: 'ui_nav_storage', allowed: () => has('storage') },
  ] },
];

const appEl = document.getElementById('app');
const state = { route: null, params: null, view: null, history: [], built: false, counts: {} };
let els = null;

// ── Shell ─────────────────────────────────────────────────────────────────

function buildShell() {
  const navList = h('nav.ev-nav__list', { 'aria-label': t('ui_app') });
  const navButtons = new Map();
  for (const g of NAV) {
    const items = g.items.filter((i) => i.allowed());
    if (!items.length) continue;
    if (g.group) navList.append(h('div.ev-nav__group', g.group));
    for (const it of items) {
      const count = h('span.ev-nav__count');
      const b = h('button.ev-nav__item', { type: 'button', title: t(it.label), on: { click: () => go(it.id, it.id === 'library' ? {} : undefined) } }, icon(it.icon), h('span', t(it.label)), count);
      navButtons.set(it.id, { b, count });
      navList.append(b);
    }
  }
  const title = h('div.ev-top__title');
  const search = h('input.dc-input', { type: 'search', placeholder: t('ui_search_placeholder'), 'aria-label': t('ui_search_placeholder') });
  search.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { go('library', { text: search.value.trim() || null }); search.blur(); }
  });
  const banner = h('div.ev-banner', { hidden: true }, icon('alert'), h('span', t('ui_core_offline')));
  const page = h('div.ev-page');
  const me = ctx.init.me || {};
  const window_ = h('div.ev-window', { role: 'dialog', 'aria-label': t('ui_app') },
    h('aside.ev-nav',
      h('div.ev-brand', brandMark('ev-brand__mark'), brandLogo('dutycam-evidence-room-white.svg', 'DutyCam Evidence Room', 'ev-brand__logo'),
        ctx.init.config.communityName ? h('div.ev-brand__sub', ctx.init.config.communityName) : null),
      navList,
      h('div.ev-nav__foot', h('span.ev-nav__me', icon('user'), me.name || ''), h('span', t('ui_brand_sub')), h('span', 'Bonez Workshop'))),
    h('main.ev-main',
      h('header.ev-top',
        title, h('span.ev-top__spacer'),
        h('label.ev-search', icon('search'), search),
        h('button.dc-btn.dc-btn--ghost.dc-btn--icon', { type: 'button', title: t('ui_close'), 'aria-label': t('ui_close'), on: { click: close } }, icon('close'))),
      banner,
      page));
  appEl.replaceChildren(window_);
  els = { navButtons, title, page, search, banner };
  state.built = true;
}

function setTitle(text, back) {
  if (!els) return;
  const parts = [];
  if (back) parts.push(h('button.dc-btn.dc-btn--ghost.dc-btn--icon', { type: 'button', title: t('ui_back'), 'aria-label': t('ui_back'), on: { click: () => backTo() } }, icon('chevronLeft')));
  parts.push(h('span', text));
  els.title.replaceChildren(...parts);
}

function setCount(route, n) {
  state.counts[route] = n;
  const nb = els && els.navButtons.get(route);
  if (nb) nb.count.textContent = route === 'library' || route === 'archive' || route === 'trash' ? String(n) : '';
}

// ── Routing ───────────────────────────────────────────────────────────────

const app = {
  go: (route, params) => go(route, params),
  open: (id) => go('item', { id }),
  back: (fallback) => backTo(fallback),
  setTitle: (text) => setTitle(text, state.route === 'item'),
  setCount,
};

function render(route, params) {
  if (state.view && state.view.destroy) state.view.destroy();
  closeModal();
  const p = params || {};
  let view;
  if (route === 'dashboard') { setTitle(t('ui_nav_dashboard')); view = renderDashboard(app); }
  else if (route === 'library' || route === 'archive' || route === 'trash') {
    setTitle(t(`ui_nav_${route}`));
    view = renderLibrary(app, Object.assign({}, p, { view: route }));
  } else if (route === 'incidents') { setTitle(t('ui_nav_incidents')); view = renderIncidents(app); }
  else if (route === 'audit') { setTitle(t('ui_nav_audit')); view = renderAudit(app); }
  else if (route === 'storage') { setTitle(t('ui_nav_storage')); view = renderStorage(app, { audit: has('audit') }); }
  else if (route === 'item') { setTitle(p.id, true); view = renderViewer(app, p.id); }
  else { route = 'dashboard'; view = renderDashboard(app); }
  state.route = route; state.params = p; state.view = view;
  els.page.replaceChildren(view.el);
  els.page.scrollTop = 0;
  for (const [id, nb] of els.navButtons) {
    if (id === route) nb.b.setAttribute('aria-current', 'page');
    else nb.b.removeAttribute('aria-current');
  }
}

function go(route, params) {
  if (state.route && !(state.route === route && route !== 'item' && params === undefined)) {
    state.history.push({ route: state.route, params: state.params });
    if (state.history.length > 30) state.history.shift();
  }
  if (route === 'library' && params === undefined) params = {};
  render(route, params);
}

function backTo(fallback) {
  const prev = state.history.pop();
  if (prev) render(prev.route, Object.assign({}, prev.params, { _back: true }));
  else render(fallback || 'library', {});
}

// ── Open / close ──────────────────────────────────────────────────────────

let opening = false;

async function open(msg) {
  if (msg && msg.baseUrl) setGameBase(msg.baseUrl);
  appEl.hidden = false;
  appEl.classList.add('is-entering');
  setTimeout(() => appEl.classList.remove('is-entering'), 260);
  if (opening) return;
  opening = true;
  if (!state.built) appEl.replaceChildren(h('div.ev-window.ev-window--message', loading()));
  try {
    const init = await rpc('init');
    const permsChanged = !ctx.init || JSON.stringify(ctx.init.me.perms) !== JSON.stringify(init.me.perms);
    setInit(init);
    if (!state.built || permsChanged) { buildShell(); state.history = []; }
    // Always re-render on open: data may have changed while the app was closed.
    render(state.route || 'dashboard', state.params);
    els.banner.hidden = !!init.coreAvailable;
  } catch (e) {
    if (e.strings) ctx.strings = e.strings;
    const retry = e.code === 'no_access' ? null : () => { opening = false; open(); };
    appEl.replaceChildren(h('div.ev-window.ev-window--message',
      h('div.ev-message', errorState(e, retry),
        h('button.dc-btn.dc-btn--ghost', { type: 'button', on: { click: close } }, t('ui_close')))));
    state.built = false;
  } finally { opening = false; }
}

function hide() {
  closeModal();
  // Keep the route; drop the view so video stops and memory is freed.
  if (state.view && state.view.destroy) state.view.destroy();
  state.view = null;
  appEl.hidden = true;
}

function close() {
  hide();
  post('close');
}

onMessage('app:open', (msg) => open(msg));
onMessage('app:close', () => hide());

document.addEventListener('keydown', (ev) => {
  if (appEl.hidden) return;
  if (ev.key === 'Escape') {
    ev.preventDefault();
    const full = document.querySelector('.ev-player.is-full');
    if (modalOpen()) closeModal();
    else if (full) full.classList.remove('is-full');
    else close();
  } else if (ev.key === '/' && document.activeElement && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
    ev.preventDefault();
    if (els) els.search.focus();
  }
});

// ── Start ─────────────────────────────────────────────────────────────────

initCapture();
if (inGame) post('ready');
if (devMode) {
  import('./dev.js').then((m) => m.startDev({ open, close: () => hide() }));
}
