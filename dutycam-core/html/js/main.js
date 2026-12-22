/** dutycam-core NUI entry: routes messages from Lua to the overlay, toasts, audio and settings. */
import { onMessage, post, inGame, resolveReply } from '../shared/nui.js';
import { OverlayView } from './overlay.js';
import { Toasts } from './toasts.js';
import { play } from './audio.js';

const app = {
  init: null,
  state: null,
  offset: 0,
  settings: null,
  now() { return Date.now() + this.offset; },
  t(key, vars) {
    const s = (this.init && this.init.strings && this.init.strings[key]) || key;
    return vars ? s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : '')) : s;
  },
};

const overlay = new OverlayView(document.getElementById('overlay'));
const toasts = new Toasts(document.getElementById('toasts'));
const settingsRoot = document.getElementById('settings-root');

function overlayModel() {
  const st = app.state;
  const cfg = app.init && app.init.config;
  if (!st || !cfg) return null;
  return {
    profile: cfg.profiles[st.prefs.profile],
    prefs: st.prefs,
    identity: st.identity,
    recording: st.recording,
    incident: st.incident,
    branding: cfg.branding,
    strings: app.init.strings,
    serverTimeZone: app.init.serverTimeZone,
  };
}

async function settings() {
  if (!app.settings) {
    const { Settings } = await import('./settings.js');
    app.settings = new Settings(settingsRoot, app);
  }
  return app.settings;
}

onMessage('init', (m) => {
  app.init = m;
  app.state = m.state;
  if (m.state && m.state.serverTime) app.offset = m.state.serverTime - Date.now();
  toasts.configure(m.config.notifications);
  toasts.brand = 'DutyCam';
  overlay.setModel(overlayModel(), m.state && m.state.serverTime);
  if (app.settings && app.settings.open) app.settings.update();
});

onMessage('state', (m) => {
  app.state = m.state;
  if (m.state.serverTime) app.offset = m.state.serverTime - Date.now();
  overlay.setModel(overlayModel(), m.state.serverTime);
  if (app.settings && app.settings.open) app.settings.update();
});

onMessage('overlay', (m) => overlay.setVisible(m.visible));
onMessage('notify', (m) => toasts.show(m.text, m.kind));
onMessage('sound', (m) => play(m.file, m.volume));
onMessage('reply', (m) => resolveReply(m.reply));
onMessage('open', async (m) => { if (!app.init) return; (await settings()).show(m.tab); });
onMessage('close', () => { if (app.settings) app.settings.hide(); });

if (inGame) {
  post('ready');
} else {
  import('./preview.js').then((p) => p.startPreview(app));
}
