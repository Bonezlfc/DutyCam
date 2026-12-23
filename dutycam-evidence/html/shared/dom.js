/**
 * Tiny DOM helpers + icon set shared by DutyCam NUIs.
 * Edit in dutycam-core/html/shared/, then run `node tools/sync-shared.js`.
 * All text goes through textContent — never innerHTML with data.
 */

import { BRAND_ART } from './brand-art.js';

/**
 * h('div.cls#id', { attrs, on: { click }, style }, children...)
 */
export function h(tag, props, ...children) {
  const m = /^([a-z0-9-]+)?((?:[.#][\w-]+)*)$/i.exec(tag) || [];
  const el = document.createElement(m[1] || 'div');
  (m[2] || '').replace(/([.#])([\w-]+)/g, (_, kind, name) => {
    if (kind === '.') el.classList.add(name); else el.id = name;
    return '';
  });
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) {
    children.unshift(props);
    props = null;
  }
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'class') el.className += ` ${v}`;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

/** Original line icons (24×24, stroke = currentColor). */
const PATHS = {
  close: 'M6 6l12 12M18 6L6 18',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z',
  camera: 'M4 7h3l2-2h6l2 2h3v12H4zM12 10a3.2 3.2 0 1 0 0 6.4A3.2 3.2 0 0 0 12 10z',
  record: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z',
  display: 'M3 5h18v12H3zM8 21h8M12 17v4',
  audio: 'M4 10h4l5-4v12l-5-4H4zM16.5 9a4 4 0 0 1 0 6M19 6.5a7.5 7.5 0 0 1 0 11',
  trigger: 'M13 3L5 14h6l-1 7 8-11h-6z',
  officer: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  duty: 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 11v6M12 7.5v.5',
  check: 'M5 12.5l4.5 4.5L19 7',
  alert: 'M12 3l10 18H2zM12 10v5M12 18v.5',
  error: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM9 9l6 6M15 9l-6 6',
  play: 'M8 5v14l11-7z',
  pause: 'M8 5v14M16 5v14',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  filter: 'M4 5h16l-6 8v5l-4 2v-7z',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.5M4 12h.5M4 18h.5',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
  archive: 'M3 5h18v4H3zM5 9v10h14V9M10 13h4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  restore: 'M4 12a8 8 0 1 0 2.3-5.7L4 8.5M4 4v4.5h4.5',
  tag: 'M3 12V4h8l10 10-8 8zM7.5 8.5v.5',
  note: 'M5 4h14v12l-4 4H5zM15 20v-4h4M9 9h6M9 13h4',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  bookmark: 'M6 4h12v17l-6-4-6 4z',
  history: 'M12 7v5l3 2M4 12a8 8 0 1 0 2.3-5.7L4 8.5M4 4v4.5h4.5',
  shield: 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6zM8.5 12l2.5 2.5 4.5-4.5',
  storage: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  dashboard: 'M4 13h7V4H4zM13 20h7v-9h-7zM13 4v5h7V4zM4 20h7v-5H4z',
  fullscreen: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  chevronLeft: 'M15 5l-7 7 7 7',
  chevronRight: 'M9 5l7 7-7 7',
  chevronDown: 'M5 9l7 7 7-7',
  plus: 'M12 5v14M5 12h14',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  copy: 'M8 8h12v12H8zM16 8V4H4v12h4',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 7v5l3 2',
  film: 'M4 4h16v16H4zM8 4v16M16 4v16M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4',
  volume: 'M4 10h4l5-4v12l-5-4H4zM16.5 9a4 4 0 0 1 0 6',
  mute: 'M4 10h4l5-4v12l-5-4H4zM17 10l4 4M21 10l-4 4',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.7L20 8.5M20 4v4.5h-4.5',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
};

export function icon(name, cls) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', PATHS[name] || PATHS.info);
  if (name === 'record') { p.setAttribute('fill', 'currentColor'); p.setAttribute('stroke', 'none'); }
  svg.appendChild(p);
  return svg;
}

/** Path of the DutyCam emblem (Bonez Workshop), as in docs/brand/dutycam-emblem-white.svg. */
const EMBLEM_D = 'M0 18 A18 18 0 0 1 18 0 H116 A116 116 0 0 1 171.07343 13.90731 A33.3 33.3 0 0 0 165.30193 49.22935 A83 83 0 1 0 174.68986 174.68986 L164.08326 164.08326 A68 68 0 1 1 159.18934 63.47685 L137.79477 84.87142 A38 38 0 1 0 147.12858 94.20523 L177.29846 64.03535 A33.3 33.3 0 0 0 218.09269 60.92657 A116 116 0 0 1 116 232 H18 A18 18 0 0 1 0 214 Z';

/**
 * The DutyCam emblem: the D-shaped camera with its record light. The body
 * takes the text colour (currentColor), the record light stays red.
 */
export function brandMark(cls) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 248 248');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const g = document.createElementNS(ns, 'g');
  g.setAttribute('transform', 'translate(8 8)');
  const body = document.createElementNS(ns, 'path');
  body.setAttribute('d', EMBLEM_D);
  body.setAttribute('fill', 'currentColor');
  const light = document.createElementNS(ns, 'circle');
  for (const [k, v] of Object.entries({ cx: 195.90307, cy: 36.09693, r: 21, fill: '#F42B39' })) light.setAttribute(k, String(v));
  g.append(body, light);
  svg.appendChild(g);
  return svg;
}

/**
 * A DutyCam logo (white versions, for the dark panels), drawn inline from
 * brand-art.js so no image file has to reach the game. The markup is our own
 * generated constant, never data. `label` is its accessible name, and shows
 * as text if the drawing were ever missing.
 */
export function brandLogo(name, label, cls) {
  const markup = BRAND_ART[name];
  const doc = markup ? new DOMParser().parseFromString(markup, 'image/svg+xml') : null;
  if (!doc || doc.documentElement.nodeName !== 'svg') {
    const text = document.createElement('span');
    text.textContent = label;
    if (cls) text.className = cls;
    return text;
  }
  const svg = document.importNode(doc.documentElement, true);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.setAttribute('focusable', 'false');
  if (cls) svg.setAttribute('class', cls);
  return svg;
}

export function debounce(fn, ms) {
  let t = null;
  const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => { t = null; fn(...args); }, ms); };
  wrapped.flush = (...args) => { clearTimeout(t); t = null; fn(...args); };
  return wrapped;
}

/** Formats bytes as KB/MB/GB. */
export function formatBytes(n) {
  if (!Number.isFinite(n)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}

export function formatDuration(ms) {
  const t = Math.max(0, Math.round((ms || 0) / 1000));
  const hh = Math.floor(t / 3600);
  const mm = Math.floor((t % 3600) / 60);
  const ss = t % 60;
  const p = (n) => String(n).padStart(2, '0');
  return hh ? `${hh}:${p(mm)}:${p(ss)}` : `${mm}:${p(ss)}`;
}
