/**
 * Server requests. In game they go NUI → Lua → server (dutycam:evidence:rpc)
 * and the server checks every permission. In a normal browser the page talks
 * to the development server (tools/evidence-dev-server.js), which runs the
 * real server modules on a simulated FiveM server.
 */
import { inGame, post } from '../shared/nui.js';

export const devMode = !inGame;
let devAs = Number(new URLSearchParams(location.search).get('as')) || 3;
let gameBase = null;

export function setDevPlayer(src) { devAs = src; }
export function devPlayer() { return devAs; }

/** Base URL of this resource's HTTP endpoint (given by Lua when the app opens). */
export function setGameBase(url) { gameBase = url || null; }

export function httpBase(publicBaseUrl) {
  if (publicBaseUrl) return publicBaseUrl.replace(/\/+$/, '');
  if (devMode) return `${location.origin}/dutycam-evidence`;
  return gameBase;
}

/**
 * Calls a server action. Resolves with the result; rejects with
 * { code, message } when the server refused or failed.
 */
export async function rpc(action, data) {
  let r;
  if (inGame) {
    r = await post('rpc', { action, data: data || {} });
  } else {
    try {
      const res = await fetch('/__dev/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, data: data || {}, as: devAs }),
      });
      r = await res.json();
    } catch (e) {
      r = { ok: false, error: 'network', message: 'Development server not reachable' };
    }
  }
  if (r && r.ok) return r.result;
  const err = new Error((r && r.message) || (r && r.error) || 'error');
  err.code = (r && r.error) || 'error';
  err.serverMessage = (r && r.message) || null;
  err.strings = (r && r.strings) || null;
  throw err;
}
