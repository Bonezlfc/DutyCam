/**
 * DutyCam overlay renderer (canvas).
 *
 * One renderer draws both the on-screen body camera overlay and the overlay
 * burned into evidence footage, so what officers see is what is saved.
 * Pure functions, no DOM access except the canvas context it is given.
 *
 * dutycam-evidence ships a byte-identical copy (checked by
 * tests/shared/shared-copies.test.js) — edit this file, then run
 * `node tools/sync-shared.js`.
 */

export const FONT_STACKS = {
  mono: '"Cascadia Mono", "Cascadia Code", Consolas, "Lucida Console", "Courier New", monospace',
  condensed: 'Bahnschrift, "Arial Narrow", "Segoe UI", Arial, sans-serif',
  ui: '"Segoe UI Variable Text", "Segoe UI", system-ui, Arial, sans-serif',
};

const SYMBOLS_BEFORE = /[#:/\\\-–—•·|]+$/;

/** Fills a line template; returns '' when every placeholder is empty. */
export function formatLine(template, values) {
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  let out = '';
  let last = 0;
  let filled = 0;
  let total = 0;
  let m;
  while ((m = re.exec(template))) {
    let literal = template.slice(last, m.index);
    const v = values[m[1]];
    const s = v === undefined || v === null ? '' : String(v);
    total++;
    if (s) filled++;
    else literal = literal.replace(SYMBOLS_BEFORE, '');
    out += literal + s;
    last = m.index + m[0].length;
  }
  out += template.slice(last);
  if (total > 0 && filled === 0) return '';
  return out.replace(/\s{3,}/g, '  ').trim();
}

const pad = (n, w) => String(n).padStart(w || 2, '0');

/** Date/time parts in a time zone ('local' = viewer, otherwise IANA zone). */
export function dateParts(epochMs, timeZone) {
  const d = new Date(epochMs);
  if (!timeZone || timeZone === 'local') {
    return { Y: d.getFullYear(), M: d.getMonth() + 1, D: d.getDate(), h: d.getHours(), m: d.getMinutes(), s: d.getSeconds(), tz: shortZone(d, undefined) };
  }
  try {
    const f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    const p = {};
    for (const part of f.formatToParts(d)) p[part.type] = part.value;
    return { Y: +p.year, M: +p.month, D: +p.day, h: +p.hour % 24, m: +p.minute, s: +p.second, tz: timeZone === 'UTC' ? 'UTC' : shortZone(d, timeZone) };
  } catch (e) {
    return dateParts(epochMs, 'local');
  }
}

function shortZone(d, timeZone) {
  try {
    const p = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName');
    return p ? p.value : '';
  } catch (e) { return ''; }
}

export function formatDate(p, fmt) {
  switch (fmt) {
    case 'MM/DD/YYYY': return `${pad(p.M)}/${pad(p.D)}/${p.Y}`;
    case 'DD/MM/YYYY': return `${pad(p.D)}/${pad(p.M)}/${p.Y}`;
    case 'DD.MM.YYYY': return `${pad(p.D)}.${pad(p.M)}.${p.Y}`;
    default: return `${p.Y}-${pad(p.M)}-${pad(p.D)}`;
  }
}

export function formatTime(p, fmt) {
  if (fmt === '12h') {
    const h = p.h % 12 === 0 ? 12 : p.h % 12;
    return `${pad(h)}:${pad(p.m)}:${pad(p.s)} ${p.h < 12 ? 'AM' : 'PM'}`;
  }
  return `${pad(p.h)}:${pad(p.m)}:${pad(p.s)}`;
}

export function formatElapsed(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/**
 * Builds placeholder values.
 * @param {object} s  overlay state: { identity, recording, prefs, profile, incident, branding, strings, serverTimeZone }
 * @param {number} now server-epoch milliseconds
 */
export function buildValues(s, now) {
  const prefs = s.prefs || {};
  const profile = s.profile || {};
  const id = s.identity || {};
  const rec = s.recording || { state: 'idle' };
  const strings = s.strings || {};
  const zone = prefs.timezone === 'utc' ? 'UTC' : prefs.timezone === 'local' ? 'local' : (s.serverTimeZone || 'local');
  const p = dateParts(now, zone);
  const recording = rec.state === 'recording' || rec.state === 'stopping';
  return {
    date: formatDate(p, prefs.dateFormat || profile.dateFormat),
    time: formatTime(p, prefs.timeFormat || profile.timeFormat),
    tz: p.tz,
    elapsed: recording && rec.startedAt ? formatElapsed(now - rec.startedAt) : '',
    status: recording ? (strings.overlay_rec || 'REC') : (strings.overlay_ready || 'READY'),
    unitId: id.unitId || '',
    callsign: id.callsign || '',
    badge: id.badge || '',
    name: id.name || '',
    abbr: id.department ? id.department.abbreviation : '',
    department: id.department ? id.department.name : '',
    service: id.serviceType ? id.serviceType.label : '',
    cameraId: id.cameraId || '',
    model: profile.model || '',
    trigger: recording && rec.startTrigger && rec.startTrigger !== 'manual' && rec.startTrigger !== 'continuation' ? (rec.startLabel || rec.startTrigger) : '',
    incident: s.incident ? s.incident.id : '',
    community: (s.branding && s.branding.communityName) || '',
  };
}

/** Lines to draw: [{ text, tone, recDot }] after visibility + empty filtering. */
export function visibleLines(s, values) {
  const show = (s.prefs && s.prefs.show) || {};
  const lines = (s.profile && s.profile.lines) || [];
  const out = [];
  for (const line of lines) {
    if (show[line.field] === false) continue;
    const text = formatLine(line.text || '', values);
    if (!text) continue;
    out.push({ text, tone: line.tone || 'primary', recDot: !!line.recDot });
  }
  return out;
}

/** Status lines turn REC-red while recording and calm (secondary) when idle. */
function toneFor(line, recording) {
  if (!line.recDot) return line.tone;
  if (recording) return line.tone === 'alert' ? 'rec' : line.tone;
  return line.tone === 'alert' ? 'secondary' : line.tone;
}

function color(theme, tone) {
  return (theme && theme[tone]) || '#FFFFFF';
}

function isTransparent(c) {
  return !c || c === 'transparent' || /rgba\([^)]*,\s*0(\.0+)?\s*\)$/.test(c) || /^#[0-9a-f]{6}00$/i.test(c);
}

function setFont(ctx, theme, px, weight) {
  const family = FONT_STACKS[(theme && theme.font) || 'mono'] || FONT_STACKS.mono;
  ctx.font = `${weight || 600} ${Math.round(px)}px ${family}`;
  if ('fontStretch' in ctx) ctx.fontStretch = theme && theme.font === 'condensed' ? 'condensed' : 'normal';
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else {
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}

function drawText(ctx, text, x, y, fill, outline, u) {
  if (outline) {
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.lineWidth = Math.max(2, 3.2 * u);
    ctx.strokeStyle = 'rgba(0,0,0,0.92)';
    ctx.strokeText(text, x, y);
  } else {
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 2 * u;
    ctx.shadowOffsetY = 1 * u;
  }
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

function drawDot(ctx, cx, cy, r, fill, outline, u) {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  if (outline) { ctx.lineWidth = Math.max(1.5, 2 * u); ctx.strokeStyle = 'rgba(0,0,0,0.9)'; ctx.stroke(); }
  ctx.fillStyle = fill;
  ctx.fill();
}

/**
 * Draws the overlay into a canvas of size (width × height).
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} s       overlay state (see buildValues) + { logoImage }
 * @param {object} frame   { width, height, now, blinkOn }
 * @returns {{x:number,y:number,w:number,h:number}|null} drawn bounds
 */
export function drawOverlay(ctx, s, frame) {
  const profile = s.profile;
  if (!profile) return null;
  const prefs = s.prefs || {};
  const theme = profile.theme || {};
  const W = frame.width;
  const H = frame.height;
  const u = (H / 1080) * ((prefs.scale || 100) / 100);
  const values = buildValues(s, frame.now);
  const lines = visibleLines(s, values);
  if (!lines.length) return null;
  const rec = s.recording || { state: 'idle' };
  const recording = rec.state === 'recording' || rec.state === 'stopping';
  const dotOn = recording && frame.blinkOn !== false;
  const position = prefs.position || profile.defaultPosition || 'top-right';
  const offX = ((prefs.offsetX || 0) / 100) * W;
  const offY = ((prefs.offsetY || 0) / 100) * H;
  const logo = profile.logoPlacement !== 'none' && s.logoImage && s.logoImage.complete && s.logoImage.naturalWidth ? s.logoImage : null;
  ctx.save();
  ctx.textBaseline = 'middle';

  let bounds;
  if (profile.layout === 'bar') bounds = drawBar(ctx, lines, theme, { W, H, u, position, offX, offY, dotOn, recording, logo, profile, deptColor: s.identity && s.identity.department && s.identity.department.color });
  else bounds = drawBlock(ctx, lines, theme, { W, H, u, position, offX, offY, dotOn, recording, logo, profile, panel: profile.layout === 'panel', deptColor: s.identity && s.identity.department && s.identity.department.color });
  ctx.restore();
  return bounds;
}

function drawBlock(ctx, lines, theme, o) {
  const { W, H, u, position, offX, offY, dotOn, recording, logo, profile, panel } = o;
  const size = (panel ? 17 : 19) * u;
  const lineH = size * (panel ? 1.36 : 1.32);
  const dotR = size * 0.30;
  const dotGap = size * 0.45;
  const margin = 28 * u;
  const pad = panel ? 12 * u : 0;
  const stripe = panel ? 4 * u : 0;

  const widths = lines.map((l, i) => {
    setFont(ctx, theme, i === 0 && panel ? size * 1.04 : size, i === 0 ? 700 : 600);
    return ctx.measureText(l.text).width + (l.recDot ? dotR * 2 + dotGap : 0);
  });
  const textW = Math.max(...widths);
  const textH = lines.length * lineH;
  const logoH = logo ? (profile.logoSize || 28) * u : 0;
  const logoW = logo ? logoH * (logo.naturalWidth / logo.naturalHeight) : 0;
  const logoTop = !!logo && profile.logoPlacement === 'top';
  const logoGap = logo ? (logoTop ? 6 * u : 10 * u) : 0;
  const innerW = logoTop ? Math.max(textW, logoW) : textW + logoW + logoGap;
  const boxW = innerW + pad * 2 + stripe;
  const boxH = (logoTop ? textH + logoH + logoGap : Math.max(textH, logoH)) + pad * 2;

  const right = position.endsWith('right');
  const bottom = position.startsWith('bottom');
  const x = right ? W - margin - boxW + offX : margin + offX;
  const y = bottom ? H - margin - boxH + offY : margin + offY;

  if (panel) {
    const bg = isTransparent(theme.background) ? 'rgba(8,13,24,0.80)' : theme.background;
    roundRect(ctx, x, y, boxW, boxH, 6 * u);
    ctx.fillStyle = bg;
    ctx.fill();
    if (!isTransparent(theme.border)) { ctx.lineWidth = Math.max(1, 1.2 * u); ctx.strokeStyle = theme.border; ctx.stroke(); }
    ctx.save();
    roundRect(ctx, x, y, boxW, boxH, 6 * u);
    ctx.clip();
    ctx.fillStyle = recording ? color(theme, 'rec') : (o.deptColor || color(theme, 'accent'));
    ctx.fillRect(x, y, stripe, boxH);
    ctx.restore();
  }

  const logoLeading = profile.logoPlacement === 'leading';
  let tx = x + pad + stripe;
  let ty = y + pad;
  if (logo) {
    let lx;
    if (logoTop) lx = right && !panel ? x + boxW - pad - logoW : tx;
    else lx = logoLeading ? tx : tx + textW + logoGap;
    const ly = y + pad + (panel || logoTop ? 0 : (lineH - size) * 0.2);
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = (theme.outline ? 3 : 2) * u;
    ctx.drawImage(logo, lx, ly, logoW, logoH);
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0;
    if (logoTop) ty += logoH + logoGap;
    else if (logoLeading) tx += logoW + logoGap;
  }
  const textBoxW = logoTop ? innerW : textW;

  ctx.textAlign = right && !panel ? 'right' : 'left';
  lines.forEach((l, i) => {
    const cy = ty + lineH * i + lineH / 2;
    setFont(ctx, theme, i === 0 && panel ? size * 1.04 : size, i === 0 ? 700 : 600);
    const tone = toneFor(l, recording);
    const fill = color(theme, tone);
    if (ctx.textAlign === 'right') {
      const endX = tx + textBoxW;
      drawText(ctx, l.text, endX, cy, fill, theme.outline, u);
      if (l.recDot) {
        const w = ctx.measureText(l.text).width;
        const cx = endX - w - dotGap - dotR;
        if (recording) { if (dotOn) drawDot(ctx, cx, cy, dotR, color(theme, 'rec'), theme.outline, u); }
        else drawDot(ctx, cx, cy, dotR * 0.7, color(theme, 'muted'), theme.outline, u);
      }
    } else {
      let lx = tx;
      if (l.recDot) {
        const cx = lx + dotR;
        if (recording) { if (dotOn) drawDot(ctx, cx, cy, dotR, color(theme, 'rec'), theme.outline, u); }
        else drawDot(ctx, cx, cy, dotR * 0.7, color(theme, 'muted'), theme.outline, u);
        lx += dotR * 2 + dotGap;
      }
      drawText(ctx, l.text, lx, cy, fill, theme.outline, u);
    }
  });
  return { x, y, w: boxW, h: boxH };
}

function drawBar(ctx, lines, theme, o) {
  const { W, H, u, position, offY, dotOn, recording, logo, profile } = o;
  let size = 17 * u;
  const padX = 18 * u;
  const gap = 14 * u;
  const dotR = size * 0.30;
  const barH = size * 2.1;
  const logoH = logo ? Math.min(barH * 0.7, (profile.logoSize || 28) * u) : 0;
  const logoW = logo ? logoH * (logo.naturalWidth / logo.naturalHeight) : 0;

  const measure = () => lines.map((l) => {
    setFont(ctx, theme, size, 600);
    return ctx.measureText(l.text).width + (l.recDot ? dotR * 2 + dotR * 1.4 : 0);
  });
  let widths = measure();
  const sepW = gap * 2 + Math.max(1, u);
  const totalW = () => widths.reduce((a, b) => a + b, 0) + sepW * (lines.length - 1) + padX * 2 + (logo ? logoW + gap : 0);
  // Shrink to fit narrow screens.
  for (let i = 0; i < 6 && totalW() > W; i++) { size *= 0.9; widths = measure(); }

  const bottom = position === 'bottom';
  const y = (bottom ? H - barH : 0) + offY;
  const bg = isTransparent(theme.background) ? 'rgba(10,12,16,0.72)' : theme.background;
  ctx.fillStyle = bg;
  ctx.fillRect(0, y, W, barH);
  if (!isTransparent(theme.border)) {
    ctx.fillStyle = theme.border;
    ctx.fillRect(0, bottom ? y : y + barH - Math.max(1, u), W, Math.max(1, u));
  }
  if (recording) {
    ctx.fillStyle = color(theme, 'rec');
    ctx.fillRect(0, bottom ? y + barH - 3 * u : y, W, 3 * u);
  }

  const cy = y + barH / 2;
  let x = padX;
  if (logo) {
    ctx.drawImage(logo, x, cy - logoH / 2, logoW, logoH);
    x += logoW + gap;
  }
  ctx.textAlign = 'left';
  // Distribute: first segments left, last segment (usually status) right-aligned.
  const lastW = widths[widths.length - 1];
  const leftEnd = W - padX - lastW;
  lines.forEach((l, i) => {
    const isLast = i === lines.length - 1 && lines.length > 1;
    let lx = isLast ? Math.max(x, leftEnd) : x;
    setFont(ctx, theme, size, i === 0 ? 700 : 600);
    const tone = toneFor(l, recording);
    if (l.recDot) {
      if (recording) { if (dotOn) drawDot(ctx, lx + dotR, cy, dotR, color(theme, 'rec'), false, u); }
      else drawDot(ctx, lx + dotR, cy, dotR * 0.7, color(theme, 'muted'), false, u);
      lx += dotR * 2 + dotR * 1.4;
    }
    drawText(ctx, l.text, lx, cy, color(theme, tone), theme.outline, u);
    if (!isLast) {
      x += widths[i] + gap;
      if (i < lines.length - 2) {
        ctx.fillStyle = 'rgba(255,255,255,0.14)';
        ctx.fillRect(x, cy - size * 0.55, Math.max(1, u), size * 1.1);
        x += gap + Math.max(1, u);
      }
    }
  });
  return { x: 0, y, w: W, h: barH };
}
