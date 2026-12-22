/** Built-in notifications (Config.Notifications.provider = 'dutycam'). */
import { h, icon } from '../shared/dom.js';

const ICONS = { info: 'info', success: 'check', warning: 'alert', error: 'error', recording: 'record' };
const MAX = 4;

export class Toasts {
  constructor(root) {
    this.root = root;
    this.duration = 4500;
    this.brand = 'DutyCam';
  }

  configure(cfg) {
    if (!cfg) return;
    this.root.dataset.pos = cfg.position || 'top-right';
    this.duration = cfg.durationMs || 4500;
  }

  show(text, kind) {
    const k = ICONS[kind] ? kind : 'info';
    const el = h('div.dc-toast', { role: k === 'error' ? 'alert' : 'status', dataset: { kind: k } },
      icon(ICONS[k], 'dc-toast__icon'),
      h('div', h('span.dc-toast__brand', this.brand), h('span', text)));
    this.root.appendChild(el);
    while (this.root.children.length > MAX) this.root.firstElementChild.remove();
    setTimeout(() => {
      el.classList.add('is-leaving');
      el.addEventListener('animationend', () => el.remove(), { once: true });
      setTimeout(() => el.remove(), 400);
    }, this.duration);
  }
}
