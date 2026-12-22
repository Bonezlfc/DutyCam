/**
 * Shared UI state and widgets for the evidence platform: strings, date
 * formatting, badges, toasts, modals and clipboard.
 */
import { h, icon, clear, formatDuration, formatBytes } from '../shared/dom.js';
import { dateParts, formatDate, formatTime } from '../shared/overlay-render.js';

export const ctx = {
  init: null,          // result of the init action
  strings: {},
  perms: new Set(),
  serverOffset: 0,     // server time − Date.now()
};

export function setInit(init) {
  ctx.init = init;
  ctx.strings = init.strings || {};
  ctx.perms = new Set((init.me && init.me.perms) || []);
  ctx.serverOffset = (init.serverTime || Date.now()) - Date.now();
}

export const has = (p) => ctx.perms.has(p) || ctx.perms.has('admin');
export const serverNow = () => Date.now() + ctx.serverOffset;

// Shown only if the server cannot be reached at all (no strings yet).
const BOOT = {
  ui_close: 'Close', ui_retry: 'Try again', ui_loading: 'Loading…',
  ui_error_generic: 'Something went wrong. Please try again.',
  ui_error_timeout: 'The server did not answer in time.',
  ui_error_network: 'The server could not be reached.',
};

/** Localized string with {placeholders}. Falls back to English, then the key. */
export function t(key, vars) {
  let s = ctx.strings[key];
  if (s === undefined) s = BOOT[key];
  if (s === undefined) s = key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
  return s;
}

// ── Formatting ────────────────────────────────────────────────────────────

function zone() { return (ctx.init && ctx.init.serverTimeZone) || 'UTC'; }
function cfg() { return (ctx.init && ctx.init.config) || {}; }

export function fmtDate(ms) {
  if (!ms) return t('ui_none');
  return formatDate(dateParts(ms, zone()), cfg().dateFormat);
}
export function fmtTime(ms) {
  if (!ms) return t('ui_none');
  return formatTime(dateParts(ms, zone()), cfg().timeFormat);
}
export function fmtDateTime(ms, withZone) {
  if (!ms) return t('ui_none');
  const p = dateParts(ms, zone());
  return `${formatDate(p, cfg().dateFormat)} ${formatTime(p, cfg().timeFormat)}${withZone && p.tz ? ` ${p.tz}` : ''}`;
}
export function fmtRelative(ms) {
  const d = serverNow() - ms;
  if (d < 60000) return 'just now';
  if (d < 3600000) return `${Math.floor(d / 60000)} min ago`;
  if (d < 86400000) return `${Math.floor(d / 3600000)} h ago`;
  return fmtDate(ms);
}
export { formatDuration, formatBytes };

/** Toolbar-friendly date input value (YYYY-MM-DD) ↔ epoch ms in the server time zone. */
export function dayStart(value) {
  if (!value) return null;
  const [Y, M, D] = value.split('-').map(Number);
  // Find the epoch ms where the server time zone shows Y-M-D 00:00.
  let guess = Date.UTC(Y, M - 1, D);
  for (let i = 0; i < 2; i++) {
    const p = dateParts(guess, zone());
    const shown = Date.UTC(p.Y, p.M - 1, p.D, p.h, p.m, p.s);
    guess += Date.UTC(Y, M - 1, D) - shown;
  }
  return guess;
}

export function stopReasonText(reason) {
  if (!reason) return t('ui_none');
  const m = /^(trigger_ended|hold_expired):([^:]+)/.exec(reason);
  if (m) return t(`stop_${m[1]}`, { trigger: triggerLabel(m[2]) });
  const k = `stop_${reason}`;
  return ctx.strings[k] ? t(k) : reason.replace(/_/g, ' ');
}

export function statusReasonText(reason) {
  if (!reason) return '';
  const k = `reason_${reason}`;
  return ctx.strings[k] ? t(k) : reason.replace(/_/g, ' ');
}

export function triggerLabel(id, fallback) {
  if (!id) return t('ui_none');
  const tr = ctx.init && (ctx.init.triggers || []).find((x) => x.id === id);
  if (tr) return tr.label;
  if (fallback) return fallback;
  if (id === 'manual') return 'Manual';
  if (id === 'continuation') return 'Continuation';
  return id.replace(/^[a-z0-9_-]+:/, '').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

export function classificationLabel(id) {
  const c = (cfg().classifications || []).find((x) => x.id === id);
  return c ? c.label : id;
}

// ── Badges ────────────────────────────────────────────────────────────────

const STATUS_TONE = {
  recording: 'rec', processing: 'info', available: 'ok', recovered: 'warn',
  capture_failed: 'warn', upload_failed: 'warn', metadata_only: '', imported: 'accent',
};

export function statusBadge(status) {
  const tone = STATUS_TONE[status];
  const b = h(`span.dc-badge${tone ? `.dc-badge--${tone}` : ''}`, t(`status_${status}`));
  if (status === 'recording') b.prepend(h('span.dc-dot.dc-dot--pulse'));
  return b;
}

export function deptChip(dept) {
  if (!dept) return null;
  const el = h('span.ev-dept', { title: dept.name || '' }, dept.abbreviation || dept.id || '—');
  if (dept.color && /^#[0-9a-f]{6}$/i.test(dept.color)) el.style.setProperty('--dept', dept.color);
  return el;
}

export function officerLine(o) {
  if (!o) return t('ui_unknown_officer');
  const name = o.name || o.unitId || t('ui_unknown_officer');
  return o.callsign ? `${name} · ${o.callsign}` : name;
}

// ── Toasts ────────────────────────────────────────────────────────────────

const TOAST_ICON = { success: 'check', error: 'error', warning: 'alert', info: 'info' };

export function toast(text, kind = 'info', ms = 4200) {
  const root = document.getElementById('toasts');
  const el = h('div.dc-toast', { dataset: { kind }, role: kind === 'error' ? 'alert' : 'status' },
    icon(TOAST_ICON[kind] || 'info', 'dc-toast__icon'), h('div', text));
  root.append(el);
  setTimeout(() => { el.classList.add('is-leaving'); setTimeout(() => el.remove(), 260); }, ms);
}

export function errorText(e) {
  const k = `ui_error_${e && e.code}`;
  if (ctx.strings[k] || BOOT[k]) return t(k);
  if (e && e.serverMessage) return e.serverMessage;
  return t('ui_error_generic');
}

export function toastError(e) { toast(errorText(e), 'error', 5200); }

// ── Clipboard ─────────────────────────────────────────────────────────────

export async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch (e) { /* NUI may refuse the async API — fall back below */ }
  const ta = h('textarea', { style: { position: 'fixed', left: '-9999px', top: '0' } });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  ta.remove();
  return ok;
}

export function copyButton(text, label) {
  const b = h('button.dc-btn.dc-btn--ghost.dc-btn--sm', { type: 'button', title: t('ui_copy') }, icon('copy'), label || null);
  b.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    const ok = await copyText(text);
    toast(ok ? t('ui_copied') : t('ui_error_generic'), ok ? 'success' : 'error', 1800);
  });
  return b;
}

// ── Modals ────────────────────────────────────────────────────────────────

let modalClose = null;

export function closeModal() {
  const root = document.getElementById('modal-root');
  clear(root);
  root.hidden = true;
  const fn = modalClose; modalClose = null;
  if (fn) fn();
}
export const modalOpen = () => !document.getElementById('modal-root').hidden;

/**
 * Opens a modal. `body` is a node; `actions` = [{ label, kind, onClick(close) }].
 * An action's onClick may return a promise; the button shows busy until it settles.
 */
export function openModal({ title, body, actions, wide, onClose }) {
  const root = document.getElementById('modal-root');
  clear(root);
  const foot = h('div.ev-modal__foot');
  const close = () => closeModal();
  for (const a of actions || []) {
    const b = h(`button.dc-btn${a.kind ? `.dc-btn--${a.kind}` : ''}`, { type: 'button' }, a.label);
    if (a.disabled) b.disabled = true;
    b.addEventListener('click', async () => {
      if (!a.onClick) { close(); return; }
      b.disabled = true;
      try { await a.onClick(close, b); } finally { if (b.isConnected) b.disabled = false; }
    });
    a.button = b;
    foot.append(b);
  }
  const modal = h(`div.ev-modal${wide ? '.ev-modal--wide' : ''}`, { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div.ev-modal__head', h('h3', title), h('button.dc-btn.dc-btn--ghost.dc-btn--icon', { type: 'button', 'aria-label': t('ui_close'), on: { click: close } }, icon('close'))),
    h('div.ev-modal__body', body),
    foot);
  root.append(modal);
  root.hidden = false;
  modalClose = onClose || null;
  root.onclick = (ev) => { if (ev.target === root) close(); };
  const first = modal.querySelector('input, textarea, select');
  if (first) setTimeout(() => first.focus(), 30);
  return { modal, close };
}

export function field(label, control, hint) {
  return h('div.ev-form', h('label', label), control, hint ? h('div.ev-form__hint', hint) : null);
}

export function loading() {
  return h('div.ev-loading', h('div.ev-spinner'), t('ui_loading'));
}

export function errorState(e, retry) {
  return h('div.ev-error', icon('error'), h('div', errorText(e)),
    retry ? h('button.dc-btn', { type: 'button', on: { click: retry } }, icon('refresh'), t('ui_retry')) : null);
}

export function empty(iconName, text, hint) {
  return h('div.dc-empty', icon(iconName), h('div', text), hint ? h('div.dc-faint', { style: { fontSize: 'var(--dc-text-sm)' } }, hint) : null);
}
