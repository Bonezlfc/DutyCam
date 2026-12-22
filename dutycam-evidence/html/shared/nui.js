/**
 * NUI bridge shared by DutyCam UIs.
 * Edit in dutycam-core/html/shared/, then run `node tools/sync-shared.js`.
 *
 * In FiveM, GetParentResourceName() exists and callbacks go to
 * https://<resource>/<name>. Opened in a normal browser, the page runs in
 * PREVIEW mode with mock data so the design can be checked without a game.
 */

export const inGame = typeof window.GetParentResourceName === 'function';
export const resourceName = inGame ? window.GetParentResourceName() : 'preview';

const handlers = new Map();
let previewHandler = null;

/** Posts to a Lua NUI callback; resolves with its JSON reply. */
export async function post(name, data) {
  if (!inGame) return previewHandler ? previewHandler(name, data || {}) : { ok: true };
  try {
    const res = await fetch(`https://${resourceName}/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(data || {}),
    });
    const text = await res.text();
    return text ? JSON.parse(text) : { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Registers a handler for messages from Lua (SendNUIMessage { type = ... }). */
export function onMessage(type, fn) {
  handlers.set(type, fn);
}

export function dispatch(msg) {
  if (!msg || typeof msg !== 'object') return;
  const fn = handlers.get(msg.type);
  if (fn) {
    try { fn(msg); } catch (e) { console.error(`[dutycam] handler ${msg.type} failed`, e); } // eslint-disable-line no-console
  }
}

window.addEventListener('message', (ev) => dispatch(ev.data));

/** Preview mode: lets a mock answer callbacks. */
export function setPreviewHandler(fn) { previewHandler = fn; }

/** Request/response helper: Lua replies arrive later as { type: 'reply', reply: { req } }. */
let reqSeq = 0;
const pending = new Map();
export function request(name, data, timeoutMs) {
  const req = ++reqSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { pending.delete(req); resolve({ ok: false, reason: 'timeout' }); }, timeoutMs || 8000);
    pending.set(req, (r) => { clearTimeout(timer); resolve(r); });
    post(name, Object.assign({}, data, { req }));
  });
}
export function resolveReply(reply) {
  const fn = reply && pending.get(reply.req);
  if (fn) { pending.delete(reply.req); fn(reply); }
}
