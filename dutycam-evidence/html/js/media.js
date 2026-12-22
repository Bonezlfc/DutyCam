/**
 * Video loading for the viewer.
 *
 * The whole file is fetched here and played from memory: the video element
 * never talks to the server. A video element cancels and re-issues HTTP
 * requests all the time (probing, buffering, seeking), and FXServer's own
 * network code warns of a race when a connection closes while a reply is
 * being written. As a precaution every request to the server's endpoint is
 * made here, one at a time, read to its last byte, and never aborted or
 * cancelled. (The server crash found on the first live playback was a
 * different bug: see toWire() in server/http.js.)
 *
 *  1. HTTP: the server's own endpoint (SetHttpHandler), in 4 MB slices.
 *  2. Game connection: when HTTP cannot be reached (firewall, proxy, mixed
 *     content) or stops answering, the rest is read in 512 KB slices through
 *     the normal request channel. Slower, but works everywhere.
 *
 * Once loaded, seeking is instant: the video is already in memory.
 */
import { rpc, httpBase } from './api.js';

const PROBE_MS = 4000;
const SLICE = 4 * 1024 * 1024;               // the server's largest single answer
const HTTP_MAX_BYTES = 1024 * 1024 * 1024;   // 1 GB: 15 minutes at 8000 kbit/s fits
const GAME_MAX_BYTES = 400 * 1024 * 1024;
const FLUSH_BYTES = 64 * 1024 * 1024;        // move parts into a Blob every 64 MB
const HTTP_TRIES = 3;

const fail = (code, message) => Object.assign(new Error(message || code), { code });
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

export function mediaUrl(media) {
  const base = httpBase(media.baseUrl);
  if (!base) return null;
  return `${base}${media.path}?t=${encodeURIComponent(media.token)}`;
}

/** Resolves with `fallback` if `p` has not settled within `ms`. `p` itself runs on: it is never cancelled. */
function within(p, ms, fallback) {
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r(fallback), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** One ranged GET, read to its last byte. No abort signal, no body cancel. */
async function getRange(url, start, end) {
  const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, cache: 'no-store' });
  const body = new Uint8Array(await res.arrayBuffer());
  const m = /bytes\s+(\d+)-(\d+)\/(\d+)/.exec(res.headers.get('Content-Range') || '');
  return { status: res.status, body, start: m ? Number(m[1]) : null, total: m ? Number(m[3]) : null };
}

function decode(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Collects slices, handing them to Blobs as it goes so the page does not hold every copy at once. */
class Collector {
  constructor(type) { this.type = type; this.blobs = []; this.parts = []; this.pending = 0; this.size = 0; }
  add(bytes) {
    this.parts.push(bytes);
    this.pending += bytes.length;
    this.size += bytes.length;
    if (this.pending >= FLUSH_BYTES) this.flush();
  }
  flush() {
    if (!this.parts.length) return;
    this.blobs.push(new Blob(this.parts));
    this.parts = [];
    this.pending = 0;
  }
  url() { this.flush(); return URL.createObjectURL(new Blob(this.blobs, { type: this.type })); }
}

/**
 * @param {string} id
 * @param {object} media    from media.token / item: { baseUrl, path, token, size, mime, http }
 * @param {object} [o]      { onProgress(fraction, via), signal }  The signal only stops
 *                          new requests; a request already sent is always read to the end.
 * @returns {Promise<{ url:string, via:'http'|'game', revoke:()=>void }>}
 */
export async function loadMedia(id, media, { onProgress, signal } = {}) {
  const out = new Collector(media.mime || 'video/webm');
  let size = Number(media.size) || 0;
  let via = 'http';
  const check = () => { if (signal && signal.aborted) throw fail('aborted'); };
  const progress = () => { if (onProgress) onProgress(size ? Math.min(1, out.size / size) : 0, via); };

  // 1. HTTP, when the endpoint answers the probe with a proper partial response.
  let url = media.http === false ? null : mediaUrl(media); // Transport.mode 'game'
  if (url) {
    const probe = await within(getRange(url, 0, 1).catch(() => null), PROBE_MS, null);
    if (probe && probe.status === 206 && probe.total) size = probe.total; else url = null;
  }
  check();
  if (url && size > HTTP_MAX_BYTES) throw fail('too_large', 'too large to play in game');
  let tries = 0;
  while (url && out.size < size) {
    check();
    progress();
    let r = null;
    try { r = await getRange(url, out.size, Math.min(size, out.size + SLICE) - 1); } catch (e) { r = null; }
    if (r && r.status === 206 && r.start === out.size && r.body.length) { out.add(r.body); tries = 0; continue; }
    if (++tries >= HTTP_TRIES) break; // the game connection finishes the job
    if (r && r.status === 401) {
      // Playback links expire (Transport.tokenSeconds): ask for a fresh one.
      try { url = mediaUrl((await rpc('media.token', { id })).media) || url; } catch (e) { break; }
    } else {
      await sleep(1000);
    }
  }

  // 2. Game connection, for whatever HTTP did not deliver.
  if (!size || out.size < size) {
    via = 'game';
    if (size - out.size > GAME_MAX_BYTES) throw fail('too_large', 'too large for the game connection');
    do {
      check();
      progress();
      const r = await rpc('media.read', { id, offset: out.size });
      size = r.size;
      if (!r.data) break;
      out.add(decode(r.data));
    } while (out.size < size);
  }
  if (!out.size) throw fail('empty', 'no video data');
  progress();
  const blobUrl = out.url();
  return { url: blobUrl, via, revoke() { URL.revokeObjectURL(blobUrl); } };
}
