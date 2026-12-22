'use strict';
/**
 * Minimal declarative validator for DutyCam configuration.
 *
 * Every problem is reported as { path, message, severity } with the exact
 * setting path (e.g. "Config.Triggers.weapon_discharge.holdSeconds"), and the
 * offending value is replaced by its documented default so the resource keeps
 * running with predictable behaviour.
 *
 * Spec shapes:
 *   { type: 'string',  default, enum, pattern, minLength, maxLength, nullable }
 *   { type: 'number' | 'integer', default, min, max, nullable }
 *   { type: 'boolean', default }
 *   { type: 'color',   default }                    #RGB #RRGGBB #RRGGBBAA rgba()/rgb() 'transparent'
 *   { type: 'array',   items, default, minItems, maxItems }
 *   { type: 'object',  props, default, allowUnknown }
 *   { type: 'map',     values, keyPattern, default } dictionary keyed by id
 *   { type: 'any',     default }
 * Any spec may add custom(value, ctx) returning a replacement value.
 */

const { asObject, asArray, deepClone } = require('./util');

const COLOR_RE = /^(#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\)|transparent)$/;

function describe(value) {
  if (value === null) return 'nil';
  if (Array.isArray(value)) return `a list (${value.length} items)`;
  if (typeof value === 'string') return `"${value.length > 40 ? value.slice(0, 40) + '…' : value}"`;
  return `${typeof value} ${typeof value === 'object' ? '' : String(value)}`.trim();
}

function fallback(spec) {
  return spec.default === undefined ? undefined : deepClone(spec.default);
}

function validate(spec, value, path, issues) {
  const ctx = {
    path,
    error(message, at) { issues.push({ path: at || path, message, severity: 'error' }); },
    warn(message, at) { issues.push({ path: at || path, message, severity: 'warning' }); },
  };

  if (value === undefined || (value === null && !spec.nullable)) {
    if (spec.required) ctx.error('is required but missing');
    // A missing section is validated as its default (or as empty), so every
    // setting inside it still gets its own default.
    if (spec.type === 'object' || spec.type === 'map') return validate(spec, spec.default === undefined ? {} : deepClone(spec.default), path, issues);
    const d = fallback(spec);
    return spec.custom && d !== undefined ? spec.custom(d, ctx) : d;
  }
  if (value === null && spec.nullable) return null;

  let out;
  switch (spec.type) {
    case 'string': {
      if (typeof value === 'number') value = String(value);
      if (typeof value !== 'string') { ctx.error(`must be text, got ${describe(value)}; using default`); return fallback(spec); }
      if (spec.enum && !spec.enum.includes(value)) {
        ctx.error(`must be one of ${spec.enum.map((e) => `'${e}'`).join(', ')}, got ${describe(value)}; using default`);
        return fallback(spec);
      }
      if (spec.minLength !== undefined && value.length < spec.minLength) { ctx.error(`must be at least ${spec.minLength} characters; using default`); return fallback(spec); }
      if (spec.maxLength !== undefined && value.length > spec.maxLength) { ctx.warn(`is longer than ${spec.maxLength} characters and was shortened`); value = value.slice(0, spec.maxLength); }
      if (spec.pattern) {
        const re = spec.pattern instanceof RegExp ? spec.pattern : new RegExp(spec.pattern);
        if (!re.test(value)) { ctx.error(`has an invalid format (${describe(value)}); expected ${spec.patternHint || re.source}; using default`); return fallback(spec); }
      }
      out = value;
      break;
    }
    case 'number':
    case 'integer': {
      if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) value = Number(value);
      if (typeof value !== 'number' || Number.isNaN(value) || !Number.isFinite(value)) { ctx.error(`must be a number, got ${describe(value)}; using default`); return fallback(spec); }
      if (spec.type === 'integer' && !Number.isInteger(value)) { ctx.warn(`must be a whole number; rounded ${value} → ${Math.round(value)}`); value = Math.round(value); }
      if (spec.min !== undefined && value < spec.min) { ctx.error(`must be ≥ ${spec.min}, got ${value}; clamped`); value = spec.min; }
      if (spec.max !== undefined && value > spec.max) { ctx.error(`must be ≤ ${spec.max}, got ${value}; clamped`); value = spec.max; }
      out = value;
      break;
    }
    case 'boolean': {
      if (typeof value !== 'boolean') { ctx.error(`must be true or false, got ${describe(value)}; using default`); return fallback(spec); }
      out = value;
      break;
    }
    case 'color': {
      if (typeof value !== 'string' || !COLOR_RE.test(value.trim())) { ctx.error(`must be a colour like '#3B82F6' or 'rgba(0,0,0,0.5)', got ${describe(value)}; using default`); return fallback(spec); }
      out = value.trim();
      break;
    }
    case 'array': {
      const arr = asArray(value);
      if (!arr) { ctx.error(`must be a list { ... }, got ${describe(value)}; using default`); return fallback(spec); }
      if (spec.minItems !== undefined && arr.length < spec.minItems) { ctx.error(`needs at least ${spec.minItems} item(s); using default`); return fallback(spec); }
      if (spec.maxItems !== undefined && arr.length > spec.maxItems) { ctx.warn(`has more than ${spec.maxItems} items; extra items ignored`); }
      out = [];
      const limit = spec.maxItems !== undefined ? Math.min(arr.length, spec.maxItems) : arr.length;
      for (let i = 0; i < limit; i++) {
        const v = spec.items ? validate(spec.items, arr[i], `${path}[${i + 1}]`, issues) : arr[i];
        if (v !== undefined) out.push(v);
      }
      break;
    }
    case 'object': {
      const obj = asObject(value);
      if (!obj) { ctx.error(`must be a table { key = value }, got ${describe(value)}; using defaults`); return validate(spec, spec.default === undefined ? {} : deepClone(spec.default), path, []); }
      out = {};
      const props = spec.props || {};
      for (const key of Object.keys(props)) {
        const v = validate(props[key], obj[key], `${path}.${key}`, issues);
        if (v !== undefined) out[key] = v;
      }
      for (const key of Object.keys(obj)) {
        if (!(key in props)) {
          if (spec.allowUnknown) out[key] = obj[key];
          else ctx.warn(`unknown setting "${key}" is ignored (typo?)`, `${path}.${key}`);
        }
      }
      break;
    }
    case 'map': {
      const obj = asObject(value);
      if (!obj) { ctx.error(`must be a table keyed by id, got ${describe(value)}; using default`); return validate(spec, spec.default === undefined ? {} : deepClone(spec.default), path, []); }
      out = {};
      for (const key of Object.keys(obj)) {
        if (spec.keyPattern && !spec.keyPattern.test(key)) { ctx.error(`key "${key}" is invalid (${spec.keyHint || spec.keyPattern.source}); entry ignored`, `${path}.${key}`); continue; }
        const v = spec.values ? validate(spec.values, obj[key], `${path}.${key}`, issues) : obj[key];
        if (v !== undefined) out[key] = v;
      }
      break;
    }
    case 'any':
      out = value;
      break;
    default:
      throw new Error(`schema: unknown type ${spec.type} at ${path}`);
  }
  return spec.custom ? spec.custom(out, ctx) : out;
}

/** Formats issues for the server console. */
function formatIssues(issues) {
  return issues.map((i) => `${i.severity === 'error' ? '✖' : '⚠'} ${i.path} ${i.message}`);
}

module.exports = { validate, formatIssues, COLOR_RE };
