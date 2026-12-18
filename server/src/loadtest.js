import { loadConfig } from './config.js';
import { executeStatement } from './databricks.js';
import { loadQueries, pickQuery } from './queries.js';

export const TARGETS = ['rt', 'serverless'];
export const MODES = [...TARGETS, 'both'];
export const MAX_CONCURRENCY = 100;
const SERIES_SECONDS = 120;
const RECENT_LIMIT = 25;
const LATENCY_WINDOW = 500;
const ERROR_BACKOFF_MS = 500;

const state = {
  running: false,
  target: 'rt',
  concurrency: 4,
  cfg: null,
  queries: [],
  workers: new Set(),
  inflight: 0,
  startedAt: null,
  stoppedAt: null,
  // Which target was active from when, so idle targets render as gaps rather than zero.
  targetHistory: [],
  buckets: new Map(),
  recent: freshRecent(),
  totals: freshTotals(),
};

function freshRecent() {
  return Object.fromEntries(TARGETS.map((t) => [t, []]));
}

function freshTotals() {
  return Object.fromEntries(TARGETS.map((t) => [t, { completed: 0, errors: 0, latencies: [] }]));
}

function record(entry) {
  const sec = Math.floor(entry.finishedAt / 1000);
  let bucket = state.buckets.get(sec);
  if (!bucket) {
    bucket = Object.fromEntries(TARGETS.map((t) => [t, { count: 0, latencySum: 0, errors: 0 }]));
    state.buckets.set(sec, bucket);
    for (const key of state.buckets.keys()) {
      if (key < sec - SERIES_SECONDS) state.buckets.delete(key);
    }
  }
  const b = bucket[entry.target];
  const t = state.totals[entry.target];
  if (entry.ok) {
    b.count += 1;
    b.latencySum += entry.latencyMs;
    t.completed += 1;
    t.latencies.push(entry.latencyMs);
    if (t.latencies.length > LATENCY_WINDOW) t.latencies.shift();
  } else {
    b.errors += 1;
    t.errors += 1;
  }
  const recent = state.recent[entry.target];
  recent.unshift(entry);
  if (recent.length > RECENT_LIMIT) recent.pop();
}

async function worker(index) {
  state.workers.add(index);
  try {
    while (state.running && index < state.concurrency) {
      // In 'both' mode workers alternate by slot, so each warehouse gets half the concurrency.
      const target = state.target === 'both' ? TARGETS[index % 2] : state.target;
      const warehouseId = target === 'rt' ? state.cfg.rtWarehouseId : state.cfg.serverlessWarehouseId;
      const query = pickQuery(state.queries);
      const submittedAt = Date.now();
      state.inflight += 1;
      try {
        const r = await executeStatement(state.cfg, warehouseId, query.sql);
        record({ target, name: query.name, sql: query.sql, submittedAt, finishedAt: Date.now(), latencyMs: r.elapsedMs, rows: r.rows.length, ok: true, statementId: r.statementId });
      } catch (err) {
        record({ target, name: query.name, sql: query.sql, submittedAt, finishedAt: Date.now(), latencyMs: Date.now() - submittedAt, ok: false, error: err.message });
        await new Promise((r) => setTimeout(r, ERROR_BACKOFF_MS));
      } finally {
        state.inflight -= 1;
      }
    }
  } finally {
    state.workers.delete(index);
  }
}

function spawnWorkers() {
  // Workers above the concurrency limit exit on their own after their current query.
  for (let i = 0; i < state.concurrency; i++) if (!state.workers.has(i)) worker(i);
}

export async function start() {
  if (state.running) return;
  const cfg = await loadConfig();
  if (!cfg.host) throw new Error('Workspace is not configured');
  if (!cfg.rtWarehouseId || !cfg.serverlessWarehouseId) throw new Error('Both warehouses must be configured');
  const queries = (await loadQueries()).filter((q) => q.enabled);
  if (!queries.length) throw new Error('Enable at least one query on the Queries page');
  state.cfg = cfg;
  state.queries = queries;
  state.running = true;
  state.startedAt = Date.now();
  state.stoppedAt = null;
  state.targetHistory = [{ target: state.target, from: state.startedAt }];
  state.buckets.clear();
  state.recent = freshRecent();
  state.totals = freshTotals();
  spawnWorkers();
}

export function setQueries(list) {
  const enabled = list.filter((q) => q.enabled);
  if (state.running && enabled.length) state.queries = enabled;
}

export function stop() {
  if (!state.running) return;
  state.running = false;
  state.stoppedAt = Date.now();
}

export function updateSettings({ target, concurrency }) {
  if (target !== undefined) {
    if (!MODES.includes(target)) throw new Error(`target must be one of ${MODES.join(', ')}`);
    if (state.running && target !== state.target) state.targetHistory.push({ target, from: Date.now() });
    state.target = target;
  }
  if (concurrency !== undefined) {
    const n = Number(concurrency);
    if (!Number.isInteger(n) || n < 1 || n > MAX_CONCURRENCY) throw new Error(`concurrency must be an integer 1-${MAX_CONCURRENCY}`);
    state.concurrency = n;
    if (state.running) spawnWorkers();
  }
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function activeTargetAt(ms) {
  let active = null;
  for (const h of state.targetHistory) if (h.from <= ms + 999) active = h.target;
  return active;
}

// In 'both' mode take an even share from each warehouse; otherwise the faster one crowds the other out.
function recentSample() {
  const lists = state.target === 'both'
    ? TARGETS.map((t, i) => state.recent[t].slice(0, Math.ceil((RECENT_LIMIT - i) / TARGETS.length)))
    : TARGETS.map((t) => state.recent[t]);
  return lists.flat().sort((a, b) => b.finishedAt - a.finishedAt).slice(0, RECENT_LIMIT);
}

export function getStatus() {
  const nowSec = Math.floor(Date.now() / 1000);
  // Exclude the current, still-filling second so the latest point isn't artificially low.
  const series = [];
  const runStart = state.startedAt ? Math.floor(state.startedAt / 1000) : Infinity;
  const runEnd = state.stoppedAt ? Math.floor(state.stoppedAt / 1000) : nowSec;
  for (let sec = nowSec - SERIES_SECONDS; sec < nowSec; sec++) {
    const b = state.buckets.get(sec);
    const inRun = sec >= runStart && sec <= runEnd;
    const activeTarget = activeTargetAt(sec * 1000);
    const point = { t: sec * 1000 };
    for (const t of TARGETS) {
      const v = b?.[t];
      point[`${t}Qps`] = v?.count ? v.count : inRun && (activeTarget === t || activeTarget === 'both') ? 0 : null;
      point[`${t}Latency`] = v && v.count ? Math.round(v.latencySum / v.count) : null;
    }
    series.push(point);
  }

  const totals = Object.fromEntries(
    TARGETS.map((t) => {
      const { completed, errors, latencies } = state.totals[t];
      const sorted = [...latencies].sort((a, b) => a - b);
      return [t, { completed, errors, p50: percentile(sorted, 50), p95: percentile(sorted, 95) }];
    }),
  );

  return {
    running: state.running,
    target: state.target,
    concurrency: state.concurrency,
    maxConcurrency: MAX_CONCURRENCY,
    activeWorkers: state.workers.size,
    inflight: state.inflight,
    startedAt: state.startedAt,
    series,
    totals,
    recent: recentSample(),
  };
}
