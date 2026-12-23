'use strict';
/**
 * dutycam-core configuration schema, defaults and cross-checks.
 * `loadConfig(raw)` never throws for bad user input: it returns the
 * normalised config plus a list of issues to print at startup.
 */

const { validate } = require('../lib/schema');
const { isPlainObject } = require('../lib/util');

const ID_RE = /^[a-z][a-z0-9_]{0,31}$/;
const ID_HINT = 'lowercase letters, digits and underscores, starting with a letter, max 32';
const KEY_NAMES_HINT = 'a FiveM key name such as F6, LBRACKET, K';

const str = (def, extra) => Object.assign({ type: 'string', default: def }, extra || {});
const num = (def, min, max, extra) => Object.assign({ type: 'number', default: def, min, max }, extra || {});
const int = (def, min, max, extra) => Object.assign({ type: 'integer', default: def, min, max }, extra || {});
const bool = (def) => ({ type: 'boolean', default: def });
const commandName = (def) => ({
  type: 'any', default: def,
  custom(v, ctx) {
    if (v === false) return false;
    if (typeof v !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_\-]{0,31}$/.test(v)) {
      ctx.error(`must be a command name (letters, digits, - and _) or false, got ${JSON.stringify(v)}; using '${def}'`);
      return def;
    }
    return v;
  },
});
const keyName = (def) => str(def, { pattern: /^[A-Z0-9_]{1,24}$/, patternHint: KEY_NAMES_HINT,
  custom: (v) => (typeof v === 'string' ? v.toUpperCase() : v) });

const BUILTIN_TRIGGERS = {
  manual: { kind: 'level', clientReportable: false },
  weapon_discharge: { kind: 'pulse', clientReportable: true },
  ers_callout: { kind: 'level', clientReportable: true },
  ers_pursuit: { kind: 'level', clientReportable: true },
  ers_pullover: { kind: 'level', clientReportable: true },
  ers_tracking: { kind: 'level', clientReportable: true },
  cad_call: { kind: 'level', clientReportable: false },
  emergency_lights: { kind: 'level', clientReportable: true },
  emergency_call: { kind: 'pulse', clientReportable: false },
  duty_change: { kind: 'pulse', clientReportable: false },
};

const triggerSpec = (defaults) => ({
  type: 'object', allowUnknown: false,
  props: {
    enabled: bool(defaults.enabled !== undefined ? defaults.enabled : true),
    kind: str(defaults.kind || 'pulse', { enum: ['level', 'pulse'] }),
    label: str(defaults.label || 'Trigger', { maxLength: 40 }),
    holdSeconds: int(defaults.holdSeconds !== undefined ? defaults.holdSeconds : 30, 0, 3600),
    stopDelaySeconds: int(defaults.stopDelaySeconds !== undefined ? defaults.stopDelaySeconds : 0, 0, 3600),
    cooldownSeconds: int(defaults.cooldownSeconds || 0, 0, 3600),
    autoActivateCamera: bool(defaults.autoActivateCamera !== undefined ? defaults.autoActivateCamera : true),
    playerCanDisable: bool(!!defaults.playerCanDisable),
    detectOnServer: bool(defaults.detectOnServer !== undefined ? defaults.detectOnServer : true),
    includeStunGun: bool(!!defaults.includeStunGun),
    excludedWeapons: { type: 'array', default: defaults.excludedWeapons || [], items: { type: 'any', custom(v, ctx) {
      if (typeof v === 'string' && /^[A-Za-z0-9_]{1,48}$/.test(v)) return v.toUpperCase();
      if (typeof v === 'number' && Number.isInteger(v)) return v;
      ctx.error('must be a weapon name like WEAPON_FLARE or a hash number; ignored');
      return undefined;
    } } },
    listen: { type: 'array', default: [], items: { type: 'object', props: {
      side: str('server', { enum: ['server', 'client'] }),
      event: str('', { minLength: 1, maxLength: 96, pattern: /^[A-Za-z0-9_:\-.@/]+$/, patternHint: 'an event name' }),
      action: str('pulse', { enum: ['pulse', 'start', 'stop'] }),
      playerArg: int(0, 0, 16),
    } } },
  },
});

const TRIGGER_DEFAULTS = {
  manual: { enabled: true, kind: 'level', label: 'Manual', autoActivateCamera: true },
  weapon_discharge: { enabled: true, kind: 'pulse', label: 'Weapon discharge', holdSeconds: 60, autoActivateCamera: true, detectOnServer: true,
    excludedWeapons: ['WEAPON_FIREEXTINGUISHER', 'WEAPON_PETROLCAN', 'WEAPON_HAZARDCAN', 'WEAPON_FERTILIZERCAN', 'WEAPON_FLARE', 'WEAPON_FLAREGUN', 'WEAPON_SNOWBALL', 'WEAPON_BALL'] },
  ers_callout: { enabled: true, kind: 'level', label: 'ERS callout', stopDelaySeconds: 30 },
  ers_pursuit: { enabled: true, kind: 'level', label: 'Pursuit', stopDelaySeconds: 30 },
  ers_pullover: { enabled: true, kind: 'level', label: 'Traffic stop', stopDelaySeconds: 15 },
  ers_tracking: { enabled: true, kind: 'level', label: 'Tracking unit', stopDelaySeconds: 60 },
  cad_call: { enabled: false, kind: 'level', label: 'CAD call', stopDelaySeconds: 30 },
  emergency_lights: { enabled: false, kind: 'level', label: 'Emergency lights', stopDelaySeconds: 20, cooldownSeconds: 10, autoActivateCamera: false, playerCanDisable: true },
  emergency_call: { enabled: true, kind: 'pulse', label: 'Emergency call', holdSeconds: 120 },
  duty_change: { enabled: false, kind: 'pulse', label: 'Duty change', holdSeconds: 10, autoActivateCamera: false },
};

const themeSpec = {
  type: 'object', props: {
    font: str('mono', { enum: ['mono', 'condensed', 'ui'] }),
    primary: { type: 'color', default: '#FFFFFF' },
    secondary: { type: 'color', default: '#E5E7EB' },
    muted: { type: 'color', default: '#9CA3AF' },
    accent: { type: 'color', default: '#60A5FA' },
    alert: { type: 'color', default: '#F59E0B' },
    rec: { type: 'color', default: '#EF4444' },
    background: { type: 'color', default: 'transparent' },
    border: { type: 'color', default: 'transparent' },
    outline: bool(false),
  },
};

const SOUND_RE = /^(custom\/)?[A-Za-z0-9_\-]{1,64}\.(wav|ogg|mp3)$/;
const soundName = (def) => str(def, { pattern: SOUND_RE, patternHint: "a file name like 'my_beep.wav' or 'custom/my_beep.ogg'" });

const LOGO_RE = /^$|^(custom\/)?[A-Za-z0-9_\-]{1,64}\.(svg|png|webp)$/;

const LINE_FIELDS = ['datetime', 'device', 'unit', 'officer', 'department', 'status', 'trigger', 'community'];

const profileSpec = {
  type: 'object', props: {
    label: str('Profile', { maxLength: 32 }),
    description: str('', { maxLength: 160 }),
    layout: str('panel', { enum: ['float', 'bar', 'panel'] }),
    positions: { type: 'array', default: ['top-right', 'top-left', 'bottom-right', 'bottom-left'], minItems: 1,
      items: str('top-right', { enum: ['top-right', 'top-left', 'bottom-right', 'bottom-left', 'top', 'bottom'] }) },
    defaultPosition: str('top-right', { enum: ['top-right', 'top-left', 'bottom-right', 'bottom-left', 'top', 'bottom'] }),
    model: str('DUTYCAM', { maxLength: 24 }),
    logo: str('', { pattern: LOGO_RE, patternHint: "'' or a file name like 'coil.svg' or 'custom/my_logo.png'" }),
    logoSize: int(28, 12, 96),
    logoPlacement: str('leading', { enum: ['top', 'leading', 'trailing', 'none'] }),
    dateFormat: str('YYYY-MM-DD', { enum: ['YYYY-MM-DD', 'MM/DD/YYYY', 'DD/MM/YYYY', 'DD.MM.YYYY'] }),
    timeFormat: str('24h', { enum: ['24h', '12h'] }),
    blinkMs: int(900, 200, 5000),
    theme: themeSpec,
    lines: { type: 'array', default: [], minItems: 1, maxItems: 12, items: { type: 'object', props: {
      field: str('device', { enum: LINE_FIELDS }),
      text: str('', { maxLength: 120 }),
      tone: str('primary', { enum: ['primary', 'secondary', 'muted', 'accent', 'alert'] }),
      recDot: bool(false),
    } } },
    sounds: { type: 'object', props: {
      powerOn: soundName('standard_power_on.wav'),
      powerOff: soundName('standard_power_off.wav'),
      recordStart: soundName('standard_rec_start.wav'),
      recordStop: soundName('standard_rec_stop.wav'),
      beep: soundName('standard_beep.wav'),
    } },
  },
};

const prefBool = (def, locked) => ({ type: 'object', props: { default: bool(def), locked: bool(!!locked) } });
const prefRange = (def, min, max) => ({ type: 'object', props: {
  default: num(def, -1000, 1000), min: num(min, -1000, 1000), max: num(max, -1000, 1000), locked: bool(false) } });
const prefOptions = (def, options) => ({ type: 'object', props: {
  default: str(def), locked: bool(false), options: { type: 'array', default: options, items: str('') } } });

const departmentSpec = {
  type: 'object', props: {
    id: str('', { required: true, pattern: ID_RE, patternHint: ID_HINT }),
    name: str('Department', { maxLength: 64 }),
    abbreviation: str('DEPT', { maxLength: 8 }),
    color: { type: 'color', default: '#3B82F6' },
    serviceType: str('police', { pattern: ID_RE, patternHint: ID_HINT }),
    permission: str('', { maxLength: 96 }),
    profiles: { type: 'array', default: ['sentinel', 'vanguard', 'standard'], minItems: 1, items: str('') },
    defaultProfile: str(''),
    callsign: { type: 'object', props: {
      pattern: str('^[A-Za-z0-9\\-]{1,16}$', { custom(v, ctx) {
        try { new RegExp(v); return v; } catch (e) { ctx.error(`is not a valid regular expression (${e.message}); using a permissive pattern`); return '^[A-Za-z0-9\\-]{1,16}$'; }
      } }),
      example: str('1A23', { maxLength: 16 }),
    } },
    unitIdFormat: str('{callsign}', { maxLength: 48 }),
    cameraIdFormat: str('X{serial}', { maxLength: 24 }),
    recording: { type: 'object', props: {
      allowManualStop: { type: 'boolean', nullable: true },
      minDurationSeconds: { type: 'integer', min: 0, max: 3600, nullable: true },
      maxDurationSeconds: { type: 'integer', min: 60, max: 21600, nullable: true },
      triggers: { type: 'map', default: {}, keyPattern: ID_RE, values: { type: 'object', allowUnknown: false, props: {
        enabled: { type: 'boolean' }, holdSeconds: { type: 'integer', min: 0, max: 3600 },
        stopDelaySeconds: { type: 'integer', min: 0, max: 3600 }, cooldownSeconds: { type: 'integer', min: 0, max: 3600 },
        autoActivateCamera: { type: 'boolean' },
      } } },
    } },
    evidence: { type: 'object', props: {
      viewDepartments: { type: 'array', default: [], items: str('') },
      // Overrides of dutycam-evidence's Config.Retention for this department's
      // items. Missing = use the evidence default; 0 = never.
      retention: { type: 'object', props: {
        archiveAfterDays: { type: 'integer', min: 0, max: 36500, nullable: true },
        trashAfterDays: { type: 'integer', min: 0, max: 36500, nullable: true },
        purgeTrashAfterDays: { type: 'integer', min: 0, max: 36500, nullable: true },
      } },
    } },
  },
};

const rootSpec = {
  type: 'object', allowUnknown: false, props: {
    Branding: { type: 'object', props: { communityName: str('DutyCam', { maxLength: 64 }) } },
    Locale: str('en', { pattern: /^[a-z]{2}(-[A-Z]{2})?$/, patternHint: "a locale code like 'en'" }),
    Logging: { type: 'object', props: {
      level: str('info', { enum: ['debug', 'info', 'warn', 'error', 'critical'] }),
      showFullIdentifiers: bool(false),
    } },
    Debug: bool(false),
    Commands: { type: 'object', props: {
      settings: commandName('dutycam'), toggleCamera: commandName('dutycamtoggle'),
      record: commandName('dutycamrec'), duty: commandName('dutycamduty'),
    } },
    Keybinds: { type: 'object', props: {
      settings: keyName('LBRACKET'), toggleCamera: keyName('RBRACKET'), record: keyName('F6'),
      toggleStartsRecording: bool(false),
    } },
    Camera: { type: 'object', props: {
      requireDuty: bool(true), autoOnWhenOnDuty: bool(false), autoOffWhenOffDuty: bool(true),
      bootTimeMs: int(1200, 0, 10000),
    } },
    Overlay: { type: 'object', props: {
      showWhen: str('active', { enum: ['active', 'recording'] }), hideInPauseMenu: bool(true),
    } },
    Beep: { type: 'object', props: {
      enabled: bool(true), intervalSeconds: int(120, 10, 3600), range: num(15, 1, 100), volume: num(0.35, 0, 1),
    } },
    NearbySounds: { type: 'object', props: {
      enabled: bool(true), range: num(15, 1, 100), volume: num(0.5, 0, 1),
    } },
    Notifications: { type: 'object', props: {
      provider: str('dutycam', { enum: ['dutycam', 'native', 'event'] }),
      customEvent: str('dutycam:notify', { maxLength: 96 }),
      position: str('top-right', { enum: ['top-right', 'top-left', 'bottom-right', 'bottom-left', 'top-center'] }),
      durationMs: int(4500, 1000, 30000),
    } },
    Duty: { type: 'object', props: {
      sources: { type: 'object', props: { dutycam: bool(true), ers: bool(true), nightshifts: bool(true), api: bool(true) } },
      defaultDepartment: { type: 'string', nullable: true, default: null },
      announce: bool(true),
      requirePermissionForIntegrations: bool(false),
    } },
    Identity: { type: 'object', props: {
      allowSelfEdit: bool(true),
      nameSources: { type: 'array', default: ['profile', 'nightshifts', 'fivem'], items: str('profile', { enum: ['profile', 'nightshifts', 'fivem'] }) },
      callsignSources: { type: 'array', default: ['nightshifts', 'profile'], items: str('profile', { enum: ['profile', 'nightshifts'] }) },
      maxNameLength: int(40, 8, 64), maxCallsignLength: int(16, 2, 24), maxBadgeLength: int(12, 1, 24),
    } },
    ServiceTypes: { type: 'array', default: [{ id: 'police', label: 'Police' }], minItems: 1, items: { type: 'object', props: {
      id: str('', { required: true, pattern: ID_RE, patternHint: ID_HINT }), label: str('Service', { maxLength: 48 }),
    } } },
    Departments: { type: 'array', default: [], items: departmentSpec },
    Profiles: { type: 'map', default: {}, keyPattern: ID_RE, keyHint: ID_HINT, values: profileSpec },
    Preferences: { type: 'object', props: {
      profile: prefOptions('department', []),
      overlayVisible: prefBool(true),
      position: prefOptions('profile', []),
      scale: prefRange(100, 60, 160),
      offsetX: prefRange(0, -25, 25),
      offsetY: prefRange(0, -25, 25),
      volume: prefRange(70, 0, 100),
      powerSounds: prefBool(true), recordSounds: prefBool(true), ownBeep: prefBool(true), hearOtherCues: prefBool(true), hearOtherBeeps: prefBool(true),
      dateFormat: prefOptions('profile', ['profile', 'YYYY-MM-DD', 'MM/DD/YYYY', 'DD/MM/YYYY', 'DD.MM.YYYY']),
      timeFormat: prefOptions('profile', ['profile', '24h', '12h']),
      timezone: prefOptions('server', ['server', 'utc', 'local']),
      show: { type: 'object', props: Object.fromEntries(LINE_FIELDS.map((f) => [f, prefBool(f !== 'community', f === 'datetime' || f === 'status')])) },
    } },
    Recording: { type: 'object', props: {
      autoTriggersEnabled: bool(true), minDurationSeconds: int(10, 0, 3600), maxDurationSeconds: int(900, 60, 21600),
      allowManualStop: bool(true), manualStopSuppressesActiveTriggers: bool(true),
      stopOnOffDuty: bool(true), stopOnCameraOff: bool(true), requireCameraOn: bool(true),
    } },
    Triggers: { type: 'object', props: Object.fromEntries(Object.keys(TRIGGER_DEFAULTS).map((k) => [k, triggerSpec(TRIGGER_DEFAULTS[k])])) },
    CustomTriggers: { type: 'array', default: [], items: { type: 'object', props: Object.assign(
      { id: str('', { required: true, pattern: ID_RE, patternHint: ID_HINT }) },
      triggerSpec({ enabled: true, kind: 'pulse', label: 'Custom trigger', holdSeconds: 30 }).props) } },
    Integrations: { type: 'object', props: {
      ers: { type: 'object', props: {
        enabled: bool(true), resource: str('night_ers', { pattern: /^[A-Za-z0-9_\-]{1,64}$/ }), dutySync: bool(true),
        serviceTypeDepartments: { type: 'map', default: {}, values: str('') },
        pollOnShiftMs: int(2000, 500, 60000), pollOffShiftMs: int(10000, 1000, 120000),
        attachCalloutMetadata: bool(true),
      } },
      nightshifts: { type: 'object', props: {
        enabled: bool(true), resource: str('night_shifts_mdt', { pattern: /^[A-Za-z0-9_\-]{1,64}$/ }), dutySync: bool(true),
        departmentMap: { type: 'map', default: {}, values: str('') },
        departmentTypeDepartments: { type: 'map', default: {}, values: str('') },
        reconcileIntervalMs: int(15000, 2000, 300000),
        linkActiveCall: bool(true),
        permissionMap: { type: 'map', default: {}, values: { type: 'array', default: [], items: str('', { pattern: /^dutycam(\.[a-z_]+)+$/, patternHint: 'a dutycam.* permission' }) } },
        adminLevelMap: { type: 'map', default: {}, values: { type: 'array', default: [], items: str('', { pattern: /^dutycam(\.[a-z_]+)+$/, patternHint: 'a dutycam.* permission' }) } },
      } },
    } },
  },
};

/**
 * Validates and normalises the raw Lua config, then applies cross-checks
 * between sections (profiles referenced by departments exist, etc.).
 */
function loadConfig(raw) {
  const issues = [];
  const input = isPlainObject(raw) ? raw : {};
  const cfg = validate(rootSpec, input, 'Config', issues);

  // ── Profiles ────────────────────────────────────────────────────────────
  if (Object.keys(cfg.Profiles).length === 0) {
    issues.push({ path: 'Config.Profiles', message: 'no valid profiles defined; built-in fallback profile "standard" created', severity: 'error' });
    cfg.Profiles.standard = validate(profileSpec, { label: 'Standard', layout: 'panel', lines: [{ field: 'datetime', text: '{date} {time}', recDot: true }] }, 'Config.Profiles.standard', []);
  }
  for (const [id, p] of Object.entries(cfg.Profiles)) {
    if (!p.positions.includes(p.defaultPosition)) {
      issues.push({ path: `Config.Profiles.${id}.defaultPosition`, message: `"${p.defaultPosition}" is not in positions; using "${p.positions[0]}"`, severity: 'warning' });
      p.defaultPosition = p.positions[0];
    }
    const barPos = p.positions.filter((x) => x === 'top' || x === 'bottom');
    if (p.layout === 'bar' && barPos.length !== p.positions.length) {
      issues.push({ path: `Config.Profiles.${id}.positions`, message: "bar layouts only support 'top' and 'bottom'", severity: 'warning' });
      p.positions = barPos.length ? barPos : ['top'];
      if (!p.positions.includes(p.defaultPosition)) p.defaultPosition = p.positions[0];
    }
    if (p.layout !== 'bar' && p.positions.some((x) => x === 'top' || x === 'bottom')) {
      issues.push({ path: `Config.Profiles.${id}.positions`, message: "'top'/'bottom' are only valid for bar layouts", severity: 'warning' });
      p.positions = p.positions.filter((x) => x !== 'top' && x !== 'bottom');
      if (!p.positions.length) p.positions = ['top-right'];
      if (!p.positions.includes(p.defaultPosition)) p.defaultPosition = p.positions[0];
    }
  }
  const profileIds = Object.keys(cfg.Profiles);

  // ── Service types ───────────────────────────────────────────────────────
  const serviceIds = new Set();
  cfg.ServiceTypes = cfg.ServiceTypes.filter((s, i) => {
    if (!s.id) return false;
    if (serviceIds.has(s.id)) { issues.push({ path: `Config.ServiceTypes[${i + 1}]`, message: `duplicate id "${s.id}" ignored`, severity: 'error' }); return false; }
    serviceIds.add(s.id);
    return true;
  });

  // ── Departments ─────────────────────────────────────────────────────────
  const deptIds = new Set();
  cfg.Departments = cfg.Departments.filter((d, i) => {
    const at = `Config.Departments[${i + 1}]`;
    if (!d.id) { issues.push({ path: at, message: 'has no valid id and was skipped', severity: 'error' }); return false; }
    if (deptIds.has(d.id)) { issues.push({ path: at, message: `duplicate department id "${d.id}" skipped`, severity: 'error' }); return false; }
    deptIds.add(d.id);
    if (!serviceIds.has(d.serviceType)) issues.push({ path: `${at}.serviceType`, message: `"${d.serviceType}" is not defined in Config.ServiceTypes`, severity: 'warning' });
    const validProfiles = d.profiles.filter((p) => profileIds.includes(p));
    for (const p of d.profiles) if (!profileIds.includes(p)) issues.push({ path: `${at}.profiles`, message: `unknown profile "${p}" removed`, severity: 'error' });
    d.profiles = validProfiles.length ? validProfiles : [profileIds[0]];
    if (!d.defaultProfile || !d.profiles.includes(d.defaultProfile)) {
      if (d.defaultProfile) issues.push({ path: `${at}.defaultProfile`, message: `"${d.defaultProfile}" is not in this department's profiles; using "${d.profiles[0]}"`, severity: 'warning' });
      d.defaultProfile = d.profiles[0];
    }
    if (!d.permission) d.permission = `dutycam.department.${d.id}`;
    for (const t of Object.keys(d.recording.triggers || {})) {
      if (!(t in cfg.Triggers) && !cfg.CustomTriggers.some((c) => c.id === t)) {
        issues.push({ path: `${at}.recording.triggers.${t}`, message: 'refers to an unknown trigger', severity: 'warning' });
      }
    }
    return true;
  });
  for (const d of cfg.Departments) {
    d.evidence.viewDepartments = d.evidence.viewDepartments.filter((v) => {
      if (deptIds.has(v)) return true;
      issues.push({ path: `Config.Departments(${d.id}).evidence.viewDepartments`, message: `unknown department "${v}" removed`, severity: 'warning' });
      return false;
    });
  }
  if (cfg.Departments.length === 0) {
    issues.push({ path: 'Config.Departments', message: 'no departments defined — nobody can go on duty with DutyCam. Add at least one department.', severity: 'error' });
  }
  if (cfg.Duty.defaultDepartment && !deptIds.has(cfg.Duty.defaultDepartment)) {
    issues.push({ path: 'Config.Duty.defaultDepartment', message: `unknown department "${cfg.Duty.defaultDepartment}"; ignored`, severity: 'warning' });
    cfg.Duty.defaultDepartment = null;
  }

  // ── Triggers ────────────────────────────────────────────────────────────
  for (const [id, meta] of Object.entries(BUILTIN_TRIGGERS)) {
    const t = cfg.Triggers[id];
    if (t.kind !== meta.kind) {
      issues.push({ path: `Config.Triggers.${id}.kind`, message: `built-in trigger kind is fixed to '${meta.kind}'`, severity: 'warning' });
      t.kind = meta.kind;
    }
  }
  const customIds = new Set();
  cfg.CustomTriggers = cfg.CustomTriggers.filter((c, i) => {
    const at = `Config.CustomTriggers[${i + 1}]`;
    if (!c.id) return false;
    if (c.id in BUILTIN_TRIGGERS || customIds.has(c.id)) { issues.push({ path: at, message: `id "${c.id}" is already used; skipped`, severity: 'error' }); return false; }
    customIds.add(c.id);
    c.listen = c.listen.filter((l) => !!l.event);
    if (!c.listen.length) issues.push({ path: `${at}.listen`, message: 'has no events; it can only be fired through the API', severity: 'warning' });
    return true;
  });

  // ── Integrations: department mappings ───────────────────────────────────
  const checkMap = (map, path) => {
    for (const [k, v] of Object.entries(map)) {
      if (!deptIds.has(v)) { issues.push({ path: `${path}.${k}`, message: `maps to unknown department "${v}"; ignored`, severity: 'warning' }); delete map[k]; }
    }
  };
  checkMap(cfg.Integrations.ers.serviceTypeDepartments, 'Config.Integrations.ers.serviceTypeDepartments');
  checkMap(cfg.Integrations.nightshifts.departmentMap, 'Config.Integrations.nightshifts.departmentMap');
  checkMap(cfg.Integrations.nightshifts.departmentTypeDepartments, 'Config.Integrations.nightshifts.departmentTypeDepartments');

  // ── Preferences ─────────────────────────────────────────────────────────
  const P = cfg.Preferences;
  P.profile.options = ['department'].concat(profileIds);
  if (!P.profile.options.includes(P.profile.default)) P.profile.default = 'department';
  P.position.options = ['profile', 'top-right', 'top-left', 'bottom-right', 'bottom-left', 'top', 'bottom'];
  if (!P.position.options.includes(P.position.default)) P.position.default = 'profile';
  for (const key of ['dateFormat', 'timeFormat', 'timezone']) {
    if (!P[key].options.includes(P[key].default)) {
      issues.push({ path: `Config.Preferences.${key}.default`, message: `"${P[key].default}" is not one of its options; using "${P[key].options[0]}"`, severity: 'warning' });
      P[key].default = P[key].options[0];
    }
  }
  for (const key of ['scale', 'offsetX', 'offsetY', 'volume']) {
    const r = P[key];
    if (r.min > r.max) { const t = r.min; r.min = r.max; r.max = t; }
    r.default = Math.min(r.max, Math.max(r.min, r.default));
  }

  if (cfg.Debug) cfg.Logging.level = 'debug';
  return { config: cfg, issues };
}

module.exports = { loadConfig, BUILTIN_TRIGGERS, TRIGGER_DEFAULTS, LINE_FIELDS, ID_RE };
