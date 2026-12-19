import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data');
const QUERIES_PATH = path.join(DATA_DIR, 'queries.json');

export const PARAM_TYPES = ['range', 'select', 'multiselect', 'daterange'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PLACEHOLDER_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
const QUERY_START_RE = /^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*(?:SELECT|WITH|VALUES|TABLE|FROM|\()/i;

// Self-contained starter workload; replace with queries against the SmartStock tables.
const DEFAULT_QUERIES = [
  {
    name: 'SKU lookup',
    sql: 'SELECT id AS sku, id % 500 AS store_id, (id * 7) % 1000 AS on_hand\nFROM range(1000000)\nWHERE id = {{sku}}',
    params: [{ name: 'sku', type: 'range', min: 0, max: 999999, integer: true }],
  },
  {
    name: 'Store stock rollup',
    sql: 'SELECT id % 500 AS store_id, id % 20 AS category, sum((id * 7) % 1000) AS units\nFROM range(1000000)\nWHERE id % 500 IN ({{stores}})\nGROUP BY 1, 2\nORDER BY 3 DESC',
    params: [
      { name: 'stores', type: 'multiselect', valueType: 'number', values: ['1', '2', '3', '5', '8', '13', '21', '34', '55', '89'], minCount: 1, maxCount: 3 },
    ],
  },
  {
    name: 'Low-stock top 10',
    sql: 'SELECT id AS sku, (id * 7) % 1000 AS on_hand\nFROM range(200000)\nWHERE (id * 7) % 1000 < {{threshold}}\nORDER BY on_hand, sku\nLIMIT 10',
    params: [{ name: 'threshold', type: 'range', min: 5, max: 25, integer: true }],
  },
  {
    name: 'Regional category counts',
    sql: 'SELECT {{region}} AS region, id % 20 AS category, count(*) AS skus\nFROM range(500000)\nGROUP BY 1, 2\nORDER BY 2',
    params: [{ name: 'region', type: 'select', valueType: 'string', values: ['North', 'South', 'East', 'West'] }],
  },
].map((q) => ({ id: randomUUID(), enabled: true, ...q }));

export function placeholders(sql) {
  return [...new Set([...sql.matchAll(PLACEHOLDER_RE)].map((m) => m[1]))];
}

function toNumber(v, label) {
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  if (String(v).trim() === '' || !Number.isFinite(n)) throw new Error(`${label} must be a number`);
  return n;
}

function toDay(v, label) {
  const str = String(v ?? '').trim();
  const ms = Date.parse(`${str}T00:00:00Z`);
  if (!DATE_RE.test(str) || Number.isNaN(ms) || fromDay(ms / DAY_MS) !== str) throw new Error(`${label} must be a valid date (YYYY-MM-DD)`);
  return ms / DAY_MS;
}

const fromDay = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);

// Orders date params so each comes after the one it must follow, and narrows every range so
// a valid pick always exists: a param ends at least a day before the earliest-ending follower.
function dateBounds(params, where = 'Query') {
  const dates = params.filter((p) => p.type === 'daterange');
  const byName = new Map(dates.map((p) => [p.name, p]));
  for (const p of dates) {
    if (!p.after) continue;
    if (p.after === p.name) throw new Error(`${where}, parameter "${p.name}": can't be after itself`);
    if (!byName.has(p.after)) throw new Error(`${where}, parameter "${p.name}": must be after "${p.after}", which isn't a date range parameter in this query`);
  }
  const order = [];
  const state = new Map();
  const visit = (p) => {
    if (state.get(p.name) === 'done') return;
    if (state.get(p.name) === 'visiting') throw new Error(`${where}: date parameters form a cycle through "${p.name}"`);
    state.set(p.name, 'visiting');
    if (p.after) visit(byName.get(p.after));
    state.set(p.name, 'done');
    order.push(p);
  };
  dates.forEach(visit);

  const bounds = new Map(dates.map((p) => [p.name, { min: toDay(p.min, p.name), max: toDay(p.max, p.name) }]));
  for (const p of order) if (p.after) bounds.get(p.name).min = Math.max(bounds.get(p.name).min, bounds.get(p.after).min + 1);
  for (const p of [...order].reverse()) if (p.after) bounds.get(p.after).max = Math.min(bounds.get(p.after).max, bounds.get(p.name).max - 1);
  for (const p of order) {
    const b = bounds.get(p.name);
    if (b.min > b.max) {
      const followers = dates.filter((f) => f.after === p.name).map((f) => `"${f.name}"`);
      const rules = [p.after && `after "${p.after}"`, followers.length && `before ${followers.join(' and ')}`].filter(Boolean);
      throw new Error(`${where}, parameter "${p.name}": no date in its range can be ${rules.join(' and ')}. Widen the date ranges.`);
    }
  }
  return { order, bounds };
}

function validateParam(p, where) {
  const name = String(p.name ?? '').trim();
  if (!NAME_RE.test(name)) throw new Error(`${where}: parameter name "${name}" must be letters, digits or _ and not start with a digit`);
  const label = `${where}, parameter "${name}"`;
  if (!PARAM_TYPES.includes(p.type)) throw new Error(`${label}: unknown type "${p.type}"`);

  if (p.type === 'daterange') {
    const min = toDay(p.min, `${label}: start date`);
    const max = toDay(p.max, `${label}: end date`);
    if (min > max) throw new Error(`${label}: start date must be on or before end date`);
    const after = String(p.after ?? '').trim();
    return { name, type: 'daterange', min: fromDay(min), max: fromDay(max), ...(after && { after }) };
  }

  if (p.type === 'range') {
    const integer = Boolean(p.integer);
    const min = toNumber(p.min, `${label}: min`);
    const max = toNumber(p.max, `${label}: max`);
    if (min > max) throw new Error(`${label}: min must be ≤ max`);
    if (integer && (!Number.isInteger(min) || !Number.isInteger(max))) throw new Error(`${label}: min and max must be whole numbers`);
    return { name, type: 'range', min, max, integer };
  }

  const valueType = p.valueType === 'number' ? 'number' : 'string';
  const values = (Array.isArray(p.values) ? p.values : []).map((v) => String(v).trim()).filter(Boolean);
  if (!values.length) throw new Error(`${label}: add at least one value`);
  if (valueType === 'number') values.forEach((v) => toNumber(v, `${label}: value "${v}"`));
  const base = { name, type: p.type, valueType, values };
  if (p.type === 'select') return base;

  const minCount = toNumber(p.minCount ?? 1, `${label}: min selections`);
  const maxCount = toNumber(p.maxCount ?? values.length, `${label}: max selections`);
  if (!Number.isInteger(minCount) || !Number.isInteger(maxCount)) throw new Error(`${label}: selection counts must be whole numbers`);
  if (minCount < 1 || minCount > maxCount || maxCount > values.length) {
    throw new Error(`${label}: selections must satisfy 1 ≤ min ≤ max ≤ ${values.length} (number of values)`);
  }
  return { ...base, minCount, maxCount };
}

export function validateQuery(q, index = 0) {
  const name = String(q.name ?? '').trim() || `Query ${index + 1}`;
  const sql = String(q.sql ?? '').trim();
  if (!sql) throw new Error(`"${name}": SQL is required`);
  if (!QUERY_START_RE.test(sql)) {
    throw new Error(`"${name}": must be a query (SELECT, WITH, VALUES, TABLE or FROM) so it can be run without the result cache`);
  }
  const params = (Array.isArray(q.params) ? q.params : []).map((p) => validateParam(p, `"${name}"`));
  const names = params.map((p) => p.name);
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) throw new Error(`"${name}": parameter "${dup}" is defined twice`);
  dateBounds(params, `"${name}"`);
  const missing = placeholders(sql).filter((n) => !names.includes(n));
  if (missing.length) throw new Error(`"${name}": no parameter defined for ${missing.map((m) => `{{${m}}}`).join(', ')}`);
  return { id: typeof q.id === 'string' && q.id ? q.id : randomUUID(), name, enabled: q.enabled !== false, sql, params };
}

export function validateQueries(list) {
  if (!Array.isArray(list)) throw new Error('Expected a list of queries');
  return list.map(validateQuery);
}

export async function loadQueries() {
  try {
    return JSON.parse(await fs.readFile(QUERIES_PATH, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return DEFAULT_QUERIES;
    throw err;
  }
}

export async function saveQueries(list) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(QUERIES_PATH, JSON.stringify(list, null, 2));
  return list;
}

const sqlString = (v) => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const literal = (v, valueType) => (valueType === 'number' ? String(Number(v)) : sqlString(v));
const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

function sample(values, count) {
  const copy = [...values];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, count);
}

function renderParam(p) {
  if (p.type === 'range') {
    if (p.integer) return String(randInt(p.min, p.max));
    return String(Math.round((p.min + Math.random() * (p.max - p.min)) * 1e6) / 1e6);
  }
  if (p.type === 'select') return literal(p.values[randInt(0, p.values.length - 1)], p.valueType);
  return sample(p.values, randInt(p.minCount, p.maxCount))
    .map((v) => literal(v, p.valueType))
    .join(', ');
}

export function renderQuery(q) {
  const byName = new Map(q.params.map((p) => [p.name, p]));
  const values = new Map();
  const { order, bounds } = dateBounds(q.params);
  const pickedDay = new Map();
  for (const p of order) {
    const b = bounds.get(p.name);
    const min = p.after ? Math.max(b.min, pickedDay.get(p.after) + 1) : b.min;
    const day = randInt(min, b.max);
    pickedDay.set(p.name, day);
    values.set(p.name, `DATE'${fromDay(day)}'`);
  }
  const sql = q.sql.replace(PLACEHOLDER_RE, (_, name) => {
    if (!values.has(name)) values.set(name, renderParam(byName.get(name)));
    return values.get(name);
  });
  return { name: q.name, sql, values: Object.fromEntries(values) };
}

// The Statement Execution API has no session conf, so `SET use_cached_result = false` isn't available.
// Serverless result-cache keys ignore comments and constant-folded literals; a non-deterministic
// always-true filter makes every statement ineligible for the cache without changing its rows.
export function uncacheable(sql) {
  const body = sql.trim().replace(/;+$/, '');
  return `SELECT * FROM (\n${body}\n) WHERE rand() >= 0`;
}

export function pickQuery(list) {
  return renderQuery(list[Math.floor(Math.random() * list.length)]);
}
