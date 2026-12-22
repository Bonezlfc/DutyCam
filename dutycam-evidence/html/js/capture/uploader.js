/**
 * Chunk upload queue for one recording. Chunks are sent strictly in order,
 * one at a time, and kept until the server acknowledges them, so a failed
 * request is simply retried. The server refuses gaps and acknowledges
 * duplicates, which makes retries safe.
 *
 *  http — PUT <url>/<seq> to the server's own HTTP endpoint (fast).
 *  game — base64 through the game connection (latent events; works when
 *         HTTP cannot be reached). 'auto' starts with http and switches to
 *         game after repeated network failures.
 */
import { post } from '../../shared/nui.js';

const RETRY_MS = [800, 2000, 4000, 8000];
const ACK_TIMEOUT_MS = 90000;
const MAX_BACKLOG_BYTES = 160 * 1024 * 1024;

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export class Uploader {
  /**
   * @param {object} o { id, mode:'auto'|'http'|'game', url, token, onState(state) }
   */
  constructor(o) {
    this.o = o;
    this.id = o.id;
    this.transport = o.mode === 'game' || !o.url ? 'game' : 'http';
    this.queue = [];          // [{ seq, blob }]
    this.produced = 0;
    this.acked = 0;
    this.bytesQueued = 0;
    this.busy = false;
    this.stopped = false;     // no more sending (limit / fatal / cancel)
    this.stopReason = null;
    this.waiters = [];
    this.pendingAck = null;   // { seq, resolve, timer }
    this.httpFailures = 0;
  }

  push(blob) {
    const seq = this.produced++;
    if (this.stopped) return;
    this.queue.push({ seq, blob });
    this.bytesQueued += blob.size;
    if (this.bytesQueued > MAX_BACKLOG_BYTES) {
      // The connection cannot keep up. Stop uploading; what arrived is kept.
      this.halt('upload_backlog');
      return;
    }
    this.pump();
  }

  halt(reason) {
    if (this.stopped) return;
    this.stopped = true;
    this.stopReason = reason;
    this.queue = [];
    this.bytesQueued = 0;
    if (this.o.onState) this.o.onState({ halted: reason });
    this.wake();
  }

  cancel() { this.halt('cancelled'); }

  /** Resolves when everything produced so far was sent (or sending stopped). */
  finish() {
    if (this.idle()) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  idle() { return this.stopped || (!this.busy && !this.queue.length); }

  wake() {
    if (!this.idle()) return;
    const w = this.waiters; this.waiters = [];
    for (const fn of w) fn();
  }

  /** Ack from the server for a game-connection chunk (relayed by Lua). */
  handleAck(msg) {
    const p = this.pendingAck;
    if (!p || msg.seq !== p.seq) return;
    clearTimeout(p.timer);
    this.pendingAck = null;
    p.resolve(msg);
  }

  async pump() {
    if (this.busy || this.stopped || !this.queue.length) { this.wake(); return; }
    this.busy = true;
    const head = this.queue[0];
    let attempt = 0;
    while (!this.stopped) {
      let r;
      try {
        r = this.transport === 'http' ? await this.sendHttp(head) : await this.sendGame(head);
      } catch (e) {
        r = { ok: false, network: true, reason: String(e && e.message || e) };
      }
      if (r.ok) {
        this.httpFailures = this.transport === 'http' ? 0 : this.httpFailures;
        break;
      }
      if (r.reason === 'file_too_large') { this.halt('size_limit_reached'); break; }
      if (r.reason === 'out_of_order' && typeof r.next === 'number' && r.next > head.seq) break; // already stored
      if (r.reason === 'not_capturing' || r.reason === 'not_owner' || r.status === 401 || r.status === 403) { this.halt(r.reason || 'refused'); break; }
      if (r.network && this.transport === 'http') {
        this.httpFailures++;
        if (this.o.mode === 'auto' && this.httpFailures >= 3) {
          this.transport = 'game';
          if (this.o.onState) this.o.onState({ transport: 'game' });
          continue;
        }
      }
      const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
      attempt++;
      if (attempt > 8) { this.halt('upload_failed'); break; }
      await new Promise((res) => setTimeout(res, wait));
    }
    if (!this.stopped && this.queue[0] === head) {
      this.queue.shift();
      this.bytesQueued -= head.blob.size;
      this.acked++;
    }
    this.busy = false;
    if (this.queue.length && !this.stopped) this.pump();
    else this.wake();
  }

  async sendHttp(item) {
    const res = await fetch(`${this.o.url}/${item.seq}`, {
      method: 'PUT',
      headers: { 'X-DutyCam-Token': this.o.token, 'Content-Type': 'application/octet-stream' },
      body: item.blob,
      cache: 'no-store',
    });
    let body = {};
    try { body = await res.json(); } catch (e) { body = {}; }
    return Object.assign({ status: res.status }, body, { ok: res.ok && body.ok !== false });
  }

  async sendGame(item) {
    const data = toBase64(await item.blob.arrayBuffer());
    const ack = new Promise((resolve) => {
      this.pendingAck = { seq: item.seq, resolve, timer: setTimeout(() => { this.pendingAck = null; resolve({ ok: false, network: true, reason: 'ack_timeout' }); }, ACK_TIMEOUT_MS) };
    });
    post('capture:chunk', { id: this.id, seq: item.seq, data });
    return ack;
  }
}
