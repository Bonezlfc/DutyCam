'use strict';
/**
 * Thin adapters over FiveM server natives. Everything FiveM-specific that the
 * core service needs goes through here, so the service itself stays testable.
 * Only used inside the FiveM server runtime.
 */

/* global GetPlayerIdentifiers, GetNumPlayerIdentifiers, GetPlayerIdentifier, GetPlayerName, IsPlayerAceAllowed,
   Player, getPlayers, emitNet, emit, GetResourceKvpString, SetResourceKvpNoSync, DeleteResourceKvpNoSync,
   FlushResourceKvp, StartFindKvp, FindKvp, EndFindKvp, GetResourceState, GetCurrentResourceName, DoesPlayerExist */

function playerIdentifiers(src) {
  const s = String(src);
  if (typeof getPlayerIdentifiers === 'function') return getPlayerIdentifiers(s); // eslint-disable-line no-undef
  const out = [];
  const n = GetNumPlayerIdentifiers(s);
  for (let i = 0; i < n; i++) out.push(GetPlayerIdentifier(s, i));
  return out;
}

const fivem = {
  getPlayerIdentifiers: playerIdentifiers,
  getPlayerName: (src) => GetPlayerName(String(src)),
  isAceAllowed: (src, node) => IsPlayerAceAllowed(String(src), node),
  playerExists: (src) => DoesPlayerExist(String(src)),
  getPlayers: () => getPlayers().map(Number),
  setPlayerState: (src, key, value, replicated) => {
    Player(Number(src)).state.set(key, value, !!replicated);
  },
  resourceState: (name) => GetResourceState(name),
};

const net = {
  send: (src, event, payload) => emitNet(event, Number(src), payload),
};

const kvBackend = {
  get: (k) => GetResourceKvpString(k),
  set: (k, v) => SetResourceKvpNoSync(k, v),
  del: (k) => DeleteResourceKvpNoSync(k),
  flush: () => FlushResourceKvp(),
  keys: (prefix) => {
    const out = [];
    const h = StartFindKvp(prefix);
    if (h === -1) return out;
    for (;;) {
      const k = FindKvp(h);
      if (!k) break;
      out.push(k);
    }
    EndFindKvp(h);
    return out;
  },
};

/** Calls another resource's export; returns `fallback` if it is missing or throws. */
function callExport(resource, name, args, fallback) {
  try {
    const res = global.exports[resource];
    if (!res) return fallback;
    const fn = res[name];
    if (typeof fn !== 'function') return fallback;
    const r = fn(...(args || []));
    return r === undefined ? fallback : r;
  } catch (e) {
    return fallback;
  }
}

module.exports = { fivem, net, kvBackend, callExport };
