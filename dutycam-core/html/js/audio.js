/** Sound playback. Files live in html/sounds (custom/ for your own). */

const SAFE = /^(custom\/)?[A-Za-z0-9_\-]{1,64}\.(wav|ogg|mp3)$/;
const cache = new Map();

export function play(file, volume) {
  if (!SAFE.test(file || '')) return;
  const v = Math.max(0, Math.min(1, Number(volume)));
  if (!v) return;
  let base = cache.get(file);
  if (!base) {
    base = new Audio(new URL(`../sounds/${file}`, import.meta.url).href);
    base.preload = 'auto';
    cache.set(file, base);
  }
  // Clone so overlapping cues (e.g. two nearby beeps) do not cut each other off.
  const a = base.cloneNode();
  a.volume = v;
  a.play().catch(() => {});
}
