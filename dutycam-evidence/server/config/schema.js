'use strict';
/**
 * dutycam-evidence configuration schema. `loadConfig(raw)` never throws for
 * bad input: invalid values fall back to documented defaults and every
 * problem is reported with its exact setting path.
 */

const { validate } = require('../lib/schema');
const { isPlainObject } = require('../lib/util');

const str = (def, extra) => Object.assign({ type: 'string', default: def }, extra || {});
const int = (def, min, max) => ({ type: 'integer', default: def, min, max });
const num = (def, min, max) => ({ type: 'number', default: def, min, max });
const bool = (def) => ({ type: 'boolean', default: def });

const ACCESS_NODES = ['access', 'view.own', 'view.department', 'view.all', 'annotate', 'edit', 'export', 'flag',
  'archive', 'delete', 'restore', 'purge', 'identifiers', 'audit', 'storage', 'admin'];

const commandName = (def) => ({
  type: 'any', default: def,
  custom(v, ctx) {
    if (v === false) return false;
    if (typeof v !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_\-]{0,31}$/.test(v)) {
      ctx.error(`must be a command name or false, got ${JSON.stringify(v)}; using '${def}'`);
      return def;
    }
    return v;
  },
});

const rootSpec = {
  type: 'object', default: {}, allowUnknown: false,
  props: {
    General: { type: 'object', default: {}, props: {
      communityName: str('San Andreas Emergency Services', { maxLength: 60 }),
      idPrefix: str('DC', { pattern: /^[A-Z0-9]{2,6}$/, patternHint: '2–6 capital letters or digits' }),
      locale: str('en', { pattern: /^[a-z]{2}(-[A-Z]{2})?$/ }),
    } },
    Logging: { type: 'object', default: {}, props: {
      level: str('info', { enum: ['debug', 'info', 'warn', 'error'] }),
      showFullIdentifiers: bool(false),
    } },
    Commands: { type: 'object', default: {}, props: {
      evidence: commandName('evidence'),
      evidenceKey: str('F9', { pattern: /^[A-Z0-9_]{1,24}$/, patternHint: 'a FiveM key name such as F9',
        custom: (v) => (typeof v === 'string' ? v.toUpperCase() : v) }),
      admin: commandName('dutycamevidence'),
    } },
    Capture: { type: 'object', default: {}, props: {
      enabled: bool(true),
      width: int(1280, 320, 3840),
      height: int(720, 180, 2160),
      fps: int(24, 10, 30),
      bitrateKbps: int(2500, 500, 8000),
      codecs: { type: 'array', default: ['vp9', 'vp8'], minItems: 1, items: str('vp8', { enum: ['vp9', 'vp8', 'av1', 'h264'] }) },
      crop: str('none', { enum: ['none', 'square'] }),
      burnInOverlay: bool(true),
      chunkSeconds: int(3, 2, 10),
      keyframeSeconds: int(2, 1, 10),
      blackFrameCheck: bool(true),
      blackFrameSeconds: int(6, 3, 60),
      thumbnail: bool(true),
      departmentModes: { type: 'map', default: {}, keyPattern: /^[a-z][a-z0-9_]{0,31}$/, keyHint: 'a dutycam-core department id',
        values: str('video', { enum: ['video', 'metadata'] }) },
    } },
    Transport: { type: 'object', default: {}, props: {
      mode: str('auto', { enum: ['auto', 'http', 'game'] }),
      publicBaseUrl: str('', { custom(v, ctx) {
        if (v === '') return v;
        if (!/^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/.test(v)) { ctx.error('must be a URL like https://example.com/dutycam-evidence; ignored'); return ''; }
        return v.replace(/\/+$/, '');
      } }),
      gameKBps: int(512, 64, 8192),
      tokenSeconds: int(900, 120, 86400),
    } },
    Storage: { type: 'object', default: {}, props: {
      path: str('', { maxLength: 400 }),
      maxFileSizeMB: int(600, 10, 16384),
      quotaGB: num(25, 0, 100000),
      officerQuotaGB: num(0, 0, 100000),
      warnAtPercent: int(85, 10, 100),
    } },
    Retention: { type: 'object', default: {}, props: {
      enabled: bool(true),
      archiveAfterDays: int(30, 0, 36500),
      trashAfterDays: int(0, 0, 36500),
      purgeTrashAfterDays: int(30, 0, 36500),
      keepFlagged: bool(true),
      checkEveryMinutes: int(60, 5, 1440),
    } },
    Access: { type: 'object', default: {}, props: {
      onDutyGrants: { type: 'array', default: ['access', 'view.own', 'annotate', 'export'], items: str('access', { enum: ACCESS_NODES }) },
      departmentScope: str('allowed', { enum: ['current', 'allowed'] }),
      ownAlwaysVisible: bool(true),
      requireDeleteReason: bool(true),
    } },
    Ui: { type: 'object', default: {}, props: {
      pageSize: int(24, 12, 96),
      allowSendToChat: bool(true),
      dateFormat: str('YYYY-MM-DD', { enum: ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD.MM.YYYY'] }),
      timeFormat: str('24h', { enum: ['24h', '12h'] }),
      classifications: { type: 'array', minItems: 1, maxItems: 40,
        default: [{ id: 'uncategorized', label: 'Uncategorized' }],
        items: { type: 'object', props: {
          id: str('', { pattern: /^[a-z][a-z0-9_]{0,31}$/, patternHint: 'lowercase id' }),
          label: str('', { minLength: 1, maxLength: 40 }),
        } } },
    } },
    Migration: { type: 'object', default: {}, props: {
      legacyResource: str('bonez-bodycam_evidence', { pattern: /^[A-Za-z0-9_\-]{1,64}$/ }),
      exportFile: str('dutycam_legacy_export.json', { pattern: /^[A-Za-z0-9_\-./]{1,120}\.json$/, patternHint: 'a .json file name' }),
    } },
  },
};

function loadConfig(raw) {
  const issues = [];
  const cfg = validate(rootSpec, isPlainObject(raw) ? raw : {}, 'Config', issues);

  const ids = new Set();
  cfg.Ui.classifications = cfg.Ui.classifications.filter((c, i) => {
    if (!c.id || !c.label) return false;
    if (ids.has(c.id)) { issues.push({ path: `Config.Ui.classifications[${i + 1}]`, message: `duplicate id "${c.id}" ignored`, severity: 'error' }); return false; }
    ids.add(c.id);
    return true;
  });
  if (!ids.has('uncategorized')) cfg.Ui.classifications.unshift({ id: 'uncategorized', label: 'Uncategorized' });

  if (cfg.Capture.width % 2 || cfg.Capture.height % 2) {
    issues.push({ path: 'Config.Capture.width', message: 'width and height must be even numbers (video encoders require it); rounded down', severity: 'warning' });
    cfg.Capture.width -= cfg.Capture.width % 2;
    cfg.Capture.height -= cfg.Capture.height % 2;
  }
  const r = cfg.Retention;
  if (r.archiveAfterDays && r.trashAfterDays && r.trashAfterDays <= r.archiveAfterDays) {
    issues.push({ path: 'Config.Retention.trashAfterDays', message: 'is not after archiveAfterDays, so items go straight to trash without being archived first', severity: 'warning' });
  }
  if (cfg.Storage.officerQuotaGB && cfg.Storage.quotaGB && cfg.Storage.officerQuotaGB > cfg.Storage.quotaGB) {
    issues.push({ path: 'Config.Storage.officerQuotaGB', message: 'is larger than the total quota', severity: 'warning' });
  }
  return { config: cfg, issues };
}

module.exports = { loadConfig, rootSpec, ACCESS_NODES };
