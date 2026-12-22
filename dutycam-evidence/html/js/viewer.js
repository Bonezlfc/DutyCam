/**
 * Evidence viewer: video review, details, notes, bookmarks, chain of custody
 * and every item action the player is allowed to take (the server decides;
 * buttons the player cannot use are not shown).
 */
import { h, icon, formatDuration, formatBytes } from '../shared/dom.js';
import { rpc } from './api.js';
import { Player } from './player.js';
import { loadMedia } from './media.js';
import {
  ctx, t, fmtDateTime, fmtRelative, statusBadge, deptChip, triggerLabel, stopReasonText, statusReasonText,
  classificationLabel, toast, toastError, openModal, field, copyButton, copyText, loading, errorState, empty,
} from './ui.js';

const ACT_ICON = {
  'evidence.created': ['record', 'accent'], 'capture.started': ['camera'], 'capture.error': ['alert', 'danger'],
  'evidence.finalized': ['check', 'ok'], 'evidence.viewed': ['film'], 'evidence.played': ['play'],
  'evidence.edited': ['edit'], 'evidence.tagged': ['tag'], 'note.added': ['note'], 'note.edited': ['note'], 'note.deleted': ['note', 'danger'],
  'bookmark.added': ['bookmark'], 'bookmark.deleted': ['bookmark', 'danger'], 'evidence.flags': ['flag'],
  'evidence.archived': ['archive'], 'evidence.unarchived': ['archive'], 'evidence.trashed': ['trash', 'danger'],
  'evidence.restored': ['restore', 'ok'], 'evidence.purged': ['trash', 'danger'], 'evidence.shared': ['link'],
  'evidence.imported': ['download', 'accent'], 'integrity.item': ['shield', 'ok'],
};

export function actionLabel(action) {
  const k = `act_${action.replace(/\./g, '_')}`;
  return ctx.strings[k] ? t(k) : action;
}

/** Short human text for an audit entry's detail. */
export function detailText(action, d) {
  if (!d || typeof d !== 'object') return '';
  const parts = [];
  if (d.reason) parts.push(`${t('ui_reason')}: ${d.reason}`);
  if (action === 'evidence.finalized') {
    parts.push(t(`status_${d.status}`) || d.status);
    if (d.statusReason) parts.push(statusReasonText(d.statusReason));
    if (d.sha256) parts.push(`SHA-256 ${d.sha256.slice(0, 16)}…`);
    if (d.size) parts.push(formatBytes(d.size));
  } else if (action === 'evidence.tagged') {
    parts.push(`${(d.from || []).join(', ') || '—'} → ${(d.to || []).join(', ') || '—'}`);
  } else if (action === 'evidence.edited') {
    for (const [k, v] of Object.entries(d)) if (v && typeof v === 'object' && 'to' in v) parts.push(`${k}: ${String(v.to === null || v.to === '' ? '—' : v.to).slice(0, 80)}`);
  } else if (action === 'note.added' || action === 'note.deleted') {
    if (d.text) parts.push(`“${String(d.text).slice(0, 120)}”`);
  } else if (action === 'note.edited') {
    if (d.to) parts.push(`“${String(d.to).slice(0, 120)}”`);
  } else if (action.startsWith('bookmark.')) {
    parts.push(`${formatDuration(d.t)} · ${d.label || ''}`);
  } else if (action === 'evidence.flags') {
    if (d.flagged !== undefined) parts.push(`${t('ui_flagged')}: ${d.flagged ? '✓' : '✕'}`);
    if (d.legalHold !== undefined) parts.push(`${t('ui_legal_hold')}: ${d.legalHold ? '✓' : '✕'}`);
  } else if (action === 'capture.error') {
    parts.push(statusReasonText(d.code));
  } else if (action === 'capture.started' || action === 'evidence.played') {
    if (d.transport) parts.push(d.transport === 'game' ? t('ui_transport_game') : t('ui_transport_http'));
    if (d.codec) parts.push(d.codec);
  } else if (action === 'integrity.item') {
    parts.push(d.ok ? t('ui_verify_ok') : d.actual === null ? t('ui_verify_missing') : t('ui_verify_bad'));
  } else if (action === 'evidence.purged' && d.sha256) {
    parts.push(`SHA-256 ${d.sha256.slice(0, 16)}…`);
  } else if (action === 'evidence.archived' || action === 'evidence.trashed') {
    if (d.by) parts.push(d.by);
  }
  return parts.filter(Boolean).join(' · ');
}

function kv(rows) {
  const dl = h('dl.ev-kv');
  for (const [k, v] of rows) {
    if (v === null || v === undefined || v === '' || v === false) continue;
    dl.append(h('dt', k), h('dd', v));
  }
  return dl;
}

export function renderViewer(app, id) {
  const root = h('div', loading());
  let item = null;
  let media = null;
  let player = null;
  let loaded = null;      // { url, via, revoke }
  let abort = null;
  let tab = 'details';
  let custody = null;
  const side = h('div.ev-viewer__side');

  function cleanup() {
    if (abort) abort.abort();
    if (player) player.destroy();
    if (loaded) loaded.revoke();
    player = null; loaded = null; abort = null;
  }

  async function act(action, data, okText) {
    try {
      const r = await rpc(action, Object.assign({ id: item.id }, data));
      if (r && r.item) { item = r.item; drawSide(); drawHead(); }
      if (okText) toast(okText, 'success', 2400);
      custody = null;
      return r;
    } catch (e) { toastError(e); return null; }
  }

  // ── Header and actions ──
  const head = h('div');
  function drawHead() {
    const c = item.can;
    const b = (ic, label, fn, kind) => h(`button.dc-btn.dc-btn--sm${kind ? `.dc-btn--${kind}` : ''}`, { type: 'button', on: { click: fn } }, icon(ic), label);
    const actions = h('div.ev-actions',
      c.edit ? b('edit', t('ui_edit_details'), editDetails) : null,
      c.flag ? b('flag', item.flags.flagged ? t('ui_unflag') : t('ui_flag'), () => act('flag.set', { flagged: !item.flags.flagged })) : null,
      c.flag ? b('shield', item.flags.legalHold ? t('ui_release_hold') : t('ui_hold'), legalHold) : null,
      c.archive ? b('archive', item.archived ? t('ui_unarchive') : t('ui_archive'), () => act('archive.set', { archived: !item.archived }, item.archived ? t('act_evidence_unarchived') : t('act_evidence_archived'))) : null,
      c.export ? b('link', t('ui_share'), share) : null,
      c.audit && item.media && item.media.file ? b('shield', t('ui_verify'), verify) : null,
      c.delete ? b('trash', t('ui_move_to_trash'), trash, 'ghost') : null,
      c.restore ? b('restore', t('ui_restore'), () => act('restore', {}, t('act_evidence_restored'))) : null,
      c.purge ? b('trash', t('ui_purge'), purge, 'danger') : null);
    head.replaceChildren(
      h('div.ev-viewer__head',
        h('span.ev-viewer__id', item.id),
        statusBadge(item.status),
        item.flags.legalHold ? h('span.dc-badge.dc-badge--info', icon('shield'), t('ui_legal_hold')) : null,
        item.flags.flagged ? h('span.dc-badge.dc-badge--warn', icon('flag'), t('ui_flagged')) : null,
        item.archived ? h('span.dc-badge', icon('archive'), t('ui_archived')) : null,
        item.deleted ? h('span.dc-badge.dc-badge--rec', icon('trash'), t('ui_in_trash')) : null,
        item.mine ? h('span.dc-badge.dc-badge--accent', t('ui_mine')) : null),
      actions);
    app.setTitle(item.title || item.id);
  }

  // ── Notices ──
  function notices() {
    const out = [];
    if (item.deleted) out.push(h('div.ev-reason.ev-reason--danger', icon('trash'), h('div', `${t('ui_in_trash')} · ${fmtDateTime(item.deleted.at)} · ${item.deleted.by ? item.deleted.by.name || '' : ''}${item.deleted.reason ? ` · ${item.deleted.reason}` : ''}`)));
    if (item.statusReason && item.status !== 'available') {
      const tone = item.status === 'imported' ? 'info' : 'warn';
      out.push(h(`div.ev-reason${tone === 'info' ? '.ev-reason--info' : ''}`, icon(tone === 'info' ? 'info' : 'alert'), h('div', `${t(`status_${item.status}`)} — ${statusReasonText(item.statusReason)}`)));
    }
    if (item.status === 'recording') out.push(h('div.ev-reason.ev-reason--info', icon('record'), h('div', t('ui_recording_live'))));
    if (item.status === 'processing') out.push(h('div.ev-reason.ev-reason--info', icon('clock'), h('div', t('ui_processing'))));
    return out;
  }

  // ── Player ──
  const playerBox = h('div');
  async function drawPlayer() {
    cleanup();
    if (media && media.kind === 'external') {
      player = new Player({ durationMs: item.durationMs, fps: 24, canBookmark: false });
      player.setBookmarks(item.bookmarks);
      playerBox.replaceChildren(player.el, h('div.ev-reason.ev-reason--info', { style: { marginTop: 'var(--dc-s3)' } }, icon('external'),
        h('div', t('ui_external_note'), ' ', h('button.dc-btn.dc-btn--sm', { type: 'button', on: { click: () => copyText(media.url).then((ok) => toast(ok ? t('ui_copied') : t('ui_error_generic'), ok ? 'success' : 'error', 1600)) } }, icon('copy'), t('ui_open_link')))));
      player.setSource(media.url);
      player.o.onError = () => player.setState('error', t('ui_video_error'));
      return;
    }
    if (!media || media.kind !== 'file') {
      playerBox.replaceChildren(h('div.ev-player.ev-player--empty', h('div.ev-player__state',
        icon(item.status === 'recording' ? 'record' : 'camera'),
        h('div', item.status === 'recording' ? t('ui_recording_live') : item.status === 'processing' ? t('ui_processing') : t('ui_video_unavailable')))));
      return;
    }
    const fps = (item.capture && item.capture.fps) || 24;
    player = new Player({
      durationMs: media.durationMs || item.durationMs, fps, canBookmark: item.can.annotate,
      onBookmark: addBookmark,
      // The video plays from memory, so an error here is the file itself: loading again would not help.
      onError: () => { if (player) player.setState('error', t('ui_video_error')); },
    });
    player.setBookmarks(item.bookmarks);
    playerBox.replaceChildren(player.el, h('div.ev-player__note', { style: { marginTop: 'var(--dc-s2)' } }, icon('mute'), t('ui_no_audio')));
    abort = new AbortController();
    const bar = h('div.ev-progress', h('div'));
    try {
      loaded = await loadMedia(item.id, media, {
        signal: abort.signal,
        onProgress: (f, via) => {
          if (!player) return;
          const pct = Math.round(f * 100);
          player.setState('loading', t(via === 'game' ? 'ui_video_via_game' : 'ui_video_loading_pct', { pct }), bar);
          bar.firstChild.style.width = `${pct}%`;
        },
      });
      if (!player) return;
      player.via = loaded.via;
      player.setSource(loaded.url);
    } catch (e) {
      if (e.code === 'aborted' || !player) return;
      player.setState('error', t(e.code === 'too_large' ? 'ui_video_too_large' : 'ui_video_error'));
    }
  }

  // ── Side panel ──
  function tabs() {
    const list = [['details', t('ui_details')], ['notes', t('ui_notes'), item.notes.length], ['bookmarks', t('ui_bookmarks'), item.bookmarks.length], ['custody', t('ui_activity')]];
    return h('div.ev-tabs', { role: 'tablist' }, list.map(([k, label, n]) => h('button.ev-tab', {
      type: 'button', role: 'tab', 'aria-selected': String(tab === k), on: { click: () => { tab = k; drawSide(); } },
    }, label, n ? h('span.ev-tab__count', String(n)) : null)));
  }

  function tagEditor() {
    const wrap = h('div.ev-tags');
    for (const tg of item.tags) {
      wrap.append(item.can.annotate
        ? h('span.ev-tag', tg, h('button', { type: 'button', 'aria-label': `${t('ui_remove')} ${tg}`, on: { click: () => act('tags.set', { tags: item.tags.filter((x) => x !== tg) }) } }, icon('close')))
        : h('span.ev-tag.ev-tag--static', tg));
    }
    if (item.can.annotate && item.tags.length < 12) {
      const input = h('input.dc-input', { type: 'text', maxLength: 24, placeholder: t('ui_tags_placeholder') });
      input.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter') return;
        const v = input.value.trim().toLowerCase();
        if (v) act('tags.set', { tags: item.tags.concat([v]) });
      });
      wrap.append(input);
    }
    if (!wrap.childElementCount) wrap.append(h('span.dc-faint', t('ui_none')));
    return wrap;
  }

  function details() {
    const o = item.officer;
    const s = item.session;
    const loc = item.location ? [item.location.street, item.location.crossing && `/ ${item.location.crossing}`, item.location.zone && `· ${item.location.zone}`, item.location.postal && `· ${item.location.postal}`].filter(Boolean).join(' ') : null;
    const triggers = (s.triggers || []).length
      ? h('div.ev-tags', s.triggers.map((tr) => h('span.dc-badge', { title: fmtDateTime(tr.firstAt) }, triggerLabel(tr.id, tr.label), tr.count > 1 ? ` ${t('ui_trigger_count', { n: tr.count })}` : '')))
      : null;
    const m = item.media;
    const out = [
      h('h4.dc-section-title', t('ui_details')),
      kv([
        [t('ui_title'), item.title || null],
        [t('ui_classification'), classificationLabel(item.classification)],
        [t('ui_incident'), item.incident ? h('span', h('button.dc-btn.dc-btn--ghost.dc-btn--sm', { type: 'button', on: { click: () => app.go('library', { incident: item.incident.id }) } }, icon('link'), item.incident.id), item.incident.label ? ` ${item.incident.label}` : '') : null],
        [t('ui_location'), loc],
      ]),
      item.description ? h('p.ev-desc', { style: { marginTop: 'var(--dc-s3)' } }, item.description) : null,
      h('h4.dc-section-title', { style: { marginTop: 'var(--dc-s5)' } }, t('ui_tags')),
      tagEditor(),
      h('h4.dc-section-title', { style: { marginTop: 'var(--dc-s5)' } }, t('ui_capture')),
      kv([
        [t('ui_started'), fmtDateTime(item.startedAt, true)],
        [t('ui_ended'), item.endedAt ? fmtDateTime(item.endedAt, true) : null],
        [t('ui_duration'), formatDuration(item.durationMs)],
        [t('ui_trigger_start'), triggerLabel(s.startTrigger, s.startLabel)],
        [t('ui_stop_reason'), s.stopReason ? stopReasonText(s.stopReason) : null],
        [t('ui_triggers'), triggers],
        [t('ui_segment'), s.segment > 1 || item.links.next ? String(s.segment) : null],
        [t('ui_legacy_clip'), item.legacy && item.legacy.clipId ? h('span.dc-mono', item.legacy.clipId) : null],
      ]),
      h('h4.dc-section-title', { style: { marginTop: 'var(--dc-s5)' } }, t('ui_officer')),
      kv([
        [t('ui_officer'), o.name || null],
        [t('ui_callsign'), o.callsign || null],
        [t('ui_badge'), o.badge || null],
        [t('ui_unit'), o.unitId && o.unitId !== o.callsign ? o.unitId : null],
        [t('ui_camera'), o.cameraId || null],
        [t('ui_department'), item.department ? h('span', deptChip(item.department), ' ', item.department.name) : null],
        [t('ui_service'), item.serviceType ? item.serviceType.label : null],
      ]),
    ];
    if (o.identifiers && Object.keys(o.identifiers).length) {
      out.push(h('h4.dc-section-title', { style: { marginTop: 'var(--dc-s5)' } }, t('ui_identifiers')),
        kv(Object.entries(o.identifiers).map(([k, v]) => [k, h('span.ev-hash', v, copyButton(v))])));
    }
    if (m && (m.file || m.externalUrl)) {
      out.push(h('h4.dc-section-title', { style: { marginTop: 'var(--dc-s5)' } }, t('ui_file')),
        kv([
          [t('ui_codec'), item.capture && item.capture.codec],
          [t('ui_resolution'), item.capture && item.capture.width ? `${item.capture.width}×${item.capture.height} @ ${item.capture.fps} fps` : null],
          [t('ui_transport'), item.capture && item.capture.transport ? (item.capture.transport === 'game' ? t('ui_transport_game') : t('ui_transport_http')) : null],
          [t('ui_file_size'), m.size ? formatBytes(m.size) : null],
          [t('ui_sha256'), m.sha256 ? h('span.ev-hash', m.sha256, copyButton(m.sha256)) : null],
          [t('ui_upload_sha256'), m.uploadSha256 && m.uploadSha256 !== m.sha256 ? h('span.ev-hash', m.uploadSha256, copyButton(m.uploadSha256)) : null],
        ]));
    }
    const ers = item.integrations && item.integrations.ers && item.integrations.ers.callout;
    if (ers) {
      out.push(h('h4.dc-section-title', { style: { marginTop: 'var(--dc-s5)' } }, 'ERS'),
        kv(Object.entries(ers).filter(([, v]) => v !== null && typeof v !== 'object').slice(0, 10).map(([k, v]) => [k, String(v)])));
    }
    return out;
  }

  function notes() {
    const out = [];
    if (item.can.annotate) {
      const ta = h('textarea.ev-textarea', { maxLength: 2000, placeholder: t('ui_note_placeholder') });
      const btn = h('button.dc-btn.dc-btn--primary.dc-btn--sm', { type: 'button' }, icon('plus'), t('ui_add_note'));
      btn.addEventListener('click', async () => {
        const text = ta.value.trim();
        if (!text) return;
        btn.disabled = true;
        const r = await act('note.add', { text });
        btn.disabled = false;
        if (r) { tab = 'notes'; drawSide(); }
      });
      out.push(h('div.ev-compose', ta, h('div.ev-compose__row', btn)));
    }
    if (!item.notes.length) { out.push(empty('note', t('ui_no_notes'))); return out; }
    out.push(h('div.ev-feed', item.notes.slice().reverse().map((n) => h('div.ev-note',
      h('div.ev-note__head', h('b', n.by ? n.by.name || '—' : '—'), h('span', fmtDateTime(n.at)), n.editedAt ? h('span', `· ${t('ui_edited')}`) : null,
        item.can.annotate ? h('span.ev-note__tools',
          h('button.dc-btn.dc-btn--ghost.dc-btn--icon.dc-btn--sm', { type: 'button', title: t('ui_edit'), on: { click: () => editNote(n) } }, icon('edit')),
          h('button.dc-btn.dc-btn--ghost.dc-btn--icon.dc-btn--sm', { type: 'button', title: t('ui_delete'), on: { click: () => act('note.delete', { noteId: n.id }) } }, icon('trash'))) : null),
      h('div.ev-note__text', n.text)))));
    return out;
  }

  function bookmarks() {
    if (!item.bookmarks.length) return [empty('bookmark', t('ui_no_bookmarks'))];
    return [h('div.ev-feed', item.bookmarks.map((b) => h('div.ev-bm',
      h('button.ev-bm__time', { type: 'button', on: { click: () => player && player.seek(b.t) } }, formatDuration(b.t)),
      h('div.ev-bm__label', h('span', b.label), h('span', `${b.by ? b.by.name || '' : ''} · ${fmtRelative(b.at)}`)),
      item.can.annotate ? h('button.dc-btn.dc-btn--ghost.dc-btn--icon.dc-btn--sm', { type: 'button', title: t('ui_remove'), on: { click: () => act('bookmark.delete', { bookmarkId: b.id }) } }, icon('close')) : null)))];
  }

  function custodyPanel(panel) {
    const render = (entries) => {
      panel.replaceChildren(
        h('p.dc-faint', { style: { fontSize: 'var(--dc-text-xs)', margin: '0 0 var(--dc-s4)' } }, t('ui_custody_note')),
        h('div.ev-custody', entries.slice().reverse().map((e) => {
          const [ic, tone] = ACT_ICON[e.action] || ['history'];
          const who = e.actor.type === 'system' ? t('ui_actor_system') : e.actor.name || e.actor.license || '—';
          return h('div.ev-cust',
            h('span.ev-cust__dot', { dataset: tone ? { tone } : {} }, icon(ic)),
            h('div.ev-cust__body',
              h('b', actionLabel(e.action)),
              h('span.ev-cust__meta', `${fmtDateTime(e.at, true)} · ${who}`),
              detailText(e.action, e.detail) ? h('span.ev-cust__detail', detailText(e.action, e.detail)) : null,
              h('span.ev-cust__hash', `#${e.seq} · ${e.hash.slice(0, 16)}…`)));
        })));
    };
    if (custody) { render(custody); return; }
    panel.replaceChildren(loading());
    rpc('custody', { id: item.id }).then((r) => { custody = r.entries; if (tab === 'custody') render(custody); })
      .catch((e) => panel.replaceChildren(errorState(e, () => custodyPanel(panel))));
  }

  function drawSide() {
    const panel = h('div.ev-tabpanel', { role: 'tabpanel' });
    if (tab === 'details') panel.append(...details().filter(Boolean));
    else if (tab === 'notes') panel.append(...notes());
    else if (tab === 'bookmarks') panel.append(...bookmarks());
    else custodyPanel(panel);
    side.replaceChildren(tabs(), panel);
    if (player) player.setBookmarks(item.bookmarks);
  }

  // ── Dialogs ──
  function addBookmark(ms) {
    const input = h('input.dc-input', { type: 'text', maxLength: 80, value: t('ui_bookmark_default') });
    openModal({
      title: `${t('ui_add_bookmark')} · ${formatDuration(ms)}`,
      body: field(t('ui_bookmark_label'), input),
      actions: [
        { label: t('ui_cancel'), kind: 'ghost' },
        { label: t('ui_save'), kind: 'primary', onClick: async (close) => { const r = await act('bookmark.add', { t: ms, label: input.value.trim() }); if (r) { close(); tab = 'bookmarks'; drawSide(); } } },
      ],
    });
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') document.querySelector('.ev-modal__foot .dc-btn--primary').click(); });
  }

  function editNote(n) {
    const ta = h('textarea.ev-textarea', { maxLength: 2000 });
    ta.value = n.text;
    openModal({
      title: t('ui_edit'),
      body: ta,
      actions: [
        { label: t('ui_cancel'), kind: 'ghost' },
        { label: t('ui_save'), kind: 'primary', onClick: async (close) => { if (await act('note.edit', { noteId: n.id, text: ta.value })) close(); } },
      ],
    });
  }

  function editDetails() {
    const title = h('input.dc-input', { type: 'text', maxLength: 120, value: item.title || '', placeholder: t('ui_title_placeholder') });
    const desc = h('textarea.ev-textarea', { maxLength: 4000, placeholder: t('ui_description_placeholder') });
    desc.value = item.description || '';
    const cls = h('select.dc-select', (ctx.init.config.classifications || []).map((c) => h('option', { value: c.id, selected: c.id === item.classification }, c.label)));
    const incId = h('input.dc-input.dc-mono', { type: 'text', maxLength: 48, value: item.incident ? item.incident.id : '' });
    const incLabel = h('input.dc-input', { type: 'text', maxLength: 96, value: item.incident ? item.incident.label || '' : '' });
    openModal({
      title: t('ui_edit_details'), wide: true,
      body: h('div', { style: { display: 'grid', gap: 'var(--dc-s4)' } },
        field(t('ui_title'), title),
        field(t('ui_description'), desc),
        field(t('ui_classification'), cls),
        h('div.ev-form-row', field(t('ui_incident_id'), incId), field(t('ui_incident_label'), incLabel))),
      actions: [
        { label: t('ui_cancel'), kind: 'ghost' },
        {
          label: t('ui_save'), kind: 'primary', onClick: async (close) => {
            const id = incId.value.trim();
            const r = await act('meta.update', {
              title: title.value, description: desc.value, classification: cls.value,
              incident: id ? { id, label: incLabel.value } : null,
            });
            if (r) close();
          },
        },
      ],
    });
  }

  function reasonDialog({ title, body, confirmLabel, kind, typeId, onConfirm }) {
    const reason = h('input.dc-input', { type: 'text', maxLength: 200 });
    const confirm = typeId ? h('input.dc-input.dc-mono', { type: 'text', maxLength: 32, autocomplete: 'off', placeholder: item.id }) : null;
    const err = h('div.ev-form__error');
    const required = ctx.init.config.requireDeleteReason || kind === 'hold';
    openModal({
      title,
      body: h('div', { style: { display: 'grid', gap: 'var(--dc-s4)' } }, h('p', body),
        field(t('ui_reason'), reason, required ? t('ui_reason_required') : null),
        confirm ? field(t('ui_confirm_type_id', { id: item.id }), confirm) : null, err),
      actions: [
        { label: t('ui_cancel'), kind: 'ghost' },
        {
          label: confirmLabel, kind: kind === 'hold' ? 'primary' : 'danger', onClick: async (close) => {
            if (required && !reason.value.trim()) { err.textContent = t('ui_reason_required'); reason.setAttribute('aria-invalid', 'true'); return; }
            if (confirm && confirm.value.trim() !== item.id) { err.textContent = t('ui_confirm_type_id', { id: item.id }); confirm.setAttribute('aria-invalid', 'true'); return; }
            if (await onConfirm(reason.value.trim(), confirm ? confirm.value.trim() : null)) close();
          },
        },
      ],
    });
  }

  function legalHold() {
    if (item.flags.legalHold) { act('flag.set', { legalHold: false }); return; }
    reasonDialog({ title: t('ui_hold_title'), body: t('ui_hold_body'), confirmLabel: t('ui_hold'), kind: 'hold', onConfirm: (reason) => act('flag.set', { legalHold: true, reason }) });
  }

  function trash() {
    reasonDialog({ title: t('ui_confirm_trash_title'), body: t('ui_confirm_trash_body'), confirmLabel: t('ui_move_to_trash'), onConfirm: (reason) => act('trash', { reason }, t('act_evidence_trashed')) });
  }

  function purge() {
    reasonDialog({
      title: t('ui_confirm_purge_title'), body: t('ui_confirm_purge_body'), confirmLabel: t('ui_purge'), typeId: true,
      onConfirm: async (reason, confirm) => {
        try {
          await rpc('purge', { id: item.id, reason, confirm });
          toast(t('act_evidence_purged'), 'success');
          app.back('trash');
          return true;
        } catch (e) { toastError(e); return false; }
      },
    });
  }

  async function share() {
    let text = '';
    try { text = (await rpc('share', { id: item.id, mode: 'summary' })).text; } catch (e) { toastError(e); return; }
    const actions = [{ label: t('ui_close'), kind: 'ghost' }];
    if (item.can.shareChat) actions.push({ label: t('ui_send_chat'), onClick: async (close) => { try { await rpc('share', { id: item.id, mode: 'chat' }); close(); } catch (e) { toastError(e); } } });
    actions.push({ label: t('ui_copy_summary'), kind: 'primary', onClick: async () => { const ok = await copyText(text); toast(ok ? t('ui_copied') : t('ui_error_generic'), ok ? 'success' : 'error', 1600); } });
    openModal({ title: t('ui_share'), body: h('div.ev-share', text), actions });
  }

  async function verify() {
    try {
      const r = await rpc('verify', { scope: 'item', id: item.id });
      if (r.ok === true) toast(t('ui_verify_ok'), 'success', 4000);
      else if (r.missing) toast(t('ui_verify_missing'), 'error', 6000);
      else toast(t('ui_verify_bad'), 'error', 6000);
      custody = null;
      if (tab === 'custody') drawSide();
    } catch (e) { toastError(e); }
  }

  // ── Linked parts ──
  function linked() {
    const ids = item.linked || [];
    if (!ids.length && !item.links.previous && !item.links.next) return null;
    const all = Array.from(new Set(ids.concat([item.links.previous, item.links.next].filter(Boolean)))).sort();
    return h('div.ev-panel',
      h('h4.dc-section-title', t('ui_linked')),
      h('div.ev-linked', all.map((x) => h('button.dc-btn.dc-btn--sm', { type: 'button', on: { click: () => app.open(x) } },
        x === item.links.previous ? icon('chevronLeft') : null, h('span.dc-mono', x), x === item.links.next ? icon('chevronRight') : null))));
  }

  async function load() {
    root.replaceChildren(loading());
    try {
      const r = await rpc('get', { id });
      item = r.item; media = r.media;
    } catch (e) { root.replaceChildren(errorState(e, load)); return; }
    drawHead();
    drawSide();
    root.replaceChildren(h('div.ev-viewer',
      h('div.ev-viewer__main', head, ...notices(), playerBox, linked()),
      side));
    drawPlayer();
  }

  load();
  return { el: root, destroy: cleanup, refresh: load };
}
