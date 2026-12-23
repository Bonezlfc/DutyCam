/**
 * Browser preview (not used in game). Loads mock data generated from the
 * real configs by `node tools/build-preview.js` and simulates the server
 * just enough to click through the overlay and settings menu.
 */
import { dispatch, setPreviewHandler } from '../shared/nui.js';
import { h } from '../shared/dom.js';

export async function startPreview(app) {
  document.body.style.background = '#1a2027';
  let init;
  try {
    init = await (await fetch(new URL('../preview/mock-init.json', import.meta.url))).json();
  } catch (e) {
    document.body.append(h('p', { style: { color: '#fff', padding: '2rem', fontFamily: 'sans-serif' } }, 'Run `node tools/build-preview.js` first to generate preview data.'));
    return;
  }
  const state = init.state;
  const push = () => { state.serverTime = Date.now(); dispatch({ type: 'state', state: JSON.parse(JSON.stringify(state)) }); };
  const P = init.config.preferences;

  const resolvePrefs = () => {
    const s = state.storedPrefs;
    const dept = init.config.departments.find((d) => d.id === state.department);
    const prefs = state.prefs;
    const pick = (k) => (P[k].locked || s[k] === undefined ? P[k].default : s[k]);
    for (const k of ['overlayVisible', 'powerSounds', 'recordSounds', 'ownBeep', 'hearOtherCues', 'hearOtherBeeps', 'scale', 'offsetX', 'offsetY', 'volume', 'timezone']) prefs[k] = pick(k);
    let profile = pick('profile');
    if (profile === 'department' || !init.config.profiles[profile]) profile = dept ? dept.defaultProfile : 'standard';
    prefs.profile = profile;
    const prof = init.config.profiles[profile];
    const pos = pick('position');
    prefs.position = pos === 'profile' || !prof.positions.includes(pos) ? prof.defaultPosition : pos;
    const df = pick('dateFormat'); prefs.dateFormat = df === 'profile' ? prof.dateFormat : df;
    const tf = pick('timeFormat'); prefs.timeFormat = tf === 'profile' ? prof.timeFormat : tf;
    prefs.show = Object.assign({}, prefs.show, s.show || {});
  };

  const reply = (req, r) => setTimeout(() => dispatch({ type: 'reply', reply: Object.assign({ req, ok: true, rejected: [] }, r) }), 120);

  setPreviewHandler((name, data) => {
    if (name === 'prefs') {
      if (data.reset) state.storedPrefs = {};
      else {
        for (const [k, v] of Object.entries(data.changes || {})) {
          if (k === 'show' || k === 'triggers') state.storedPrefs[k] = Object.assign({}, state.storedPrefs[k] || {}, v);
          else state.storedPrefs[k] = v;
        }
      }
      resolvePrefs();
      push();
      reply(data.req, { message: 'Settings saved.' });
    } else if (name === 'profile') {
      Object.assign(state.profile, data.profile);
      state.identity.name = data.profile.name || state.identity.name;
      state.identity.callsign = (data.profile.callsign || '').toUpperCase();
      state.identity.unitId = state.identity.callsign;
      state.identity.badge = data.profile.badge;
      push();
      reply(data.req, { message: 'Officer profile saved.' });
    } else if (name === 'duty') {
      if (data.action === 'off') { state.duty.onDuty = false; state.duty.ownSource = false; }
      else {
        const d = init.config.departments.find((x) => x.id === data.department);
        state.duty = { onDuty: true, departmentId: d.id, source: 'dutycam', ownSource: true, since: Date.now() };
        state.department = d.id;
        state.identity.department = { id: d.id, name: d.name, abbreviation: d.abbreviation, color: d.color };
        resolvePrefs();
      }
      push();
      reply(data.req, {});
    } else if (name === 'camera') {
      state.camera.active = !state.camera.active;
      if (!state.camera.active) state.recording = { state: 'idle' };
      push();
      dispatch({ type: 'overlay', visible: state.camera.active });
    } else if (name === 'record') {
      const rec = state.recording.state !== 'idle';
      if (data.action === 'stop' || (data.action === 'toggle' && rec)) state.recording = { state: 'idle' };
      else {
        state.camera.active = true;
        state.recording = { state: 'recording', sessionId: 'S-preview', startedAt: Date.now(), startTrigger: 'manual', startLabel: 'Manual', triggers: [{ id: 'manual', label: 'Manual' }], activeTriggers: ['manual'] };
      }
      push();
      dispatch({ type: 'overlay', visible: true });
    } else if (name === 'close') {
      dispatch({ type: 'close' });
    }
    return { ok: true };
  });

  state.serverTime = Date.now(); // the mock file holds the time it was generated
  dispatch(Object.assign({ type: 'init' }, init));
  dispatch({ type: 'overlay', visible: true });

  const params = new URLSearchParams(location.search);
  const { post } = await import('../shared/nui.js');
  const bar = h('div.dc-preview-bar',
    h('strong', 'PREVIEW'),
    h('button.dc-btn.dc-btn--sm', { type: 'button', on: { click: () => dispatch({ type: 'open', tab: 'camera' }) } }, 'Open settings'),
    h('button.dc-btn.dc-btn--sm', { type: 'button', on: { click: () => post('record', { action: 'toggle' }) } }, 'Toggle recording'),
    h('button.dc-btn.dc-btn--sm', { type: 'button', on: { click: () => dispatch({ type: 'notify', text: 'Recording started — Weapon discharge.', kind: 'recording' }) } }, 'Toast'));
  if (!params.has('clean')) document.body.append(bar);
  if (params.get('tab')) dispatch({ type: 'open', tab: params.get('tab') });
  if (params.has('rec')) post('record', { action: 'start' });
  if (params.get('profile')) {
    state.storedPrefs.profile = params.get('profile');
    resolvePrefs();
    push();
  }
}
