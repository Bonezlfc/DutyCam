/**
 * Browser preview harness (never loaded in game). Talks to
 * tools/evidence-dev-server.js, which runs the REAL dutycam-core and
 * dutycam-evidence server code on a simulated FiveM server, and stands in
 * for client/*.lua: NUI callbacks are forwarded to it and the messages Lua
 * would send (capture start/stop/ack) are polled from it.
 *
 * The capture engine records an animated TEST PATTERN here, because only
 * FiveM can provide the game view.
 */
import { h } from '../shared/dom.js';
import { dispatch, setPreviewHandler, onMessage } from '../shared/nui.js';
import { setDevPlayer, devPlayer } from './api.js';
import { setDevHooks } from './capture/engine.js';
import { toast } from './ui.js';

const PLAYERS = [
  [3, 'Supervisor (all permissions)'],
  [1, 'Officer One (on-duty grants)'],
  [2, 'Civilian (no access)'],
];

export function startDev(shell) {
  document.body.style.background = '#1a2027';
  let since = -1; // start from "now": the seed's old messages are not replayed
  let recording = false;

  setPreviewHandler(async (name, data) => {
    try {
      const res = await fetch('/__dev/nui', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, data, as: devPlayer() }) });
      return await res.json();
    } catch (e) { return { ok: false }; }
  });

  async function poll() {
    try {
      const res = await fetch(`/__dev/events?as=${devPlayer()}&since=${since}`);
      const r = await res.json();
      since = r.next;
      for (const m of r.messages) dispatch(m);
    } catch (e) { /* dev server stopped */ }
    setTimeout(poll, 350);
  }

  const status = h('span', 'idle');
  const preview = h('div');
  const recBtn = h('button.dc-btn.dc-btn--sm', { type: 'button' }, 'Record (test pattern)');
  recBtn.addEventListener('click', async () => {
    recBtn.disabled = true;
    await fetch('/__dev/record', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ as: devPlayer(), action: recording ? 'stop' : 'start' }) });
    recBtn.disabled = false;
  });
  const who = h('select.dc-select', PLAYERS.map(([src, label]) => h('option', { value: String(src), selected: src === devPlayer() }, label)));
  who.addEventListener('change', () => {
    setDevPlayer(Number(who.value));
    since = -1;
    shell.close();
    shell.open();
  });
  const openBtn = h('button.dc-btn.dc-btn--sm', { type: 'button', on: { click: () => shell.open() } }, 'Open');

  setDevHooks({
    onStart(s) {
      window.__dutycamDevSession = s; // for inspecting a test recording from devtools
      recording = true;
      recBtn.textContent = 'Stop recording';
      status.textContent = `recording ${s.id} · ${s.transport}`;
      s.canvas.style.cssText = '';
      preview.replaceChildren(s.canvas);
    },
    onEnd(s) {
      recording = false;
      recBtn.textContent = 'Record (test pattern)';
      status.textContent = s.failure ? `failed: ${s.failure}` : `sent ${s.id}`;
      preview.replaceChildren();
    },
  });

  onMessage('dev:toast', (m) => toast(m.text, m.kind === 'error' || m.kind === 'success' || m.kind === 'warning' ? m.kind : 'info'));
  document.body.append(h('div.ev-dev', h('b', 'PREVIEW'), h('span', 'simulated server'), who, openBtn, recBtn, status, preview));
  poll();
  shell.open();
}
