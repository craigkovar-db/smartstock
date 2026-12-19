import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api, type LoadTestStatus, type Mode, type QueryRecord, type SeriesPoint, type Target, type ScaleEvent, type WarehouseSizing, type WarehouseStatus } from './api';

const TARGET_LABEL: Record<Target, string> = { rt: 'Lakehouse//RT', serverless: 'Serverless SQL' };
const SERIES_COLOR: Record<Target, string> = { rt: '#2a78d6', serverless: '#eb6834' };
const TARGETS: Target[] = ['rt', 'serverless'];
const MODES: { mode: Mode; label: string; swatches: Target[] }[] = [
  { mode: 'rt', label: TARGET_LABEL.rt, swatches: ['rt'] },
  { mode: 'serverless', label: TARGET_LABEL.serverless, swatches: ['serverless'] },
  { mode: 'both', label: 'Both (50/50)', swatches: ['rt', 'serverless'] },
];

const usePoll = (fn: () => void, ms: number) => {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    ref.current();
    const id = setInterval(() => ref.current(), ms);
    return () => clearInterval(id);
  }, [ms]);
};

export default function LoadTestPage({ onOpenSetup }: { onOpenSetup: () => void }) {
  const [status, setStatus] = useState<LoadTestStatus | null>(null);
  const [warehouses, setWarehouses] = useState<Record<Target, WarehouseStatus> | null>(null);
  const [concurrency, setConcurrency] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pending = useRef(false);

  usePoll(() => {
    api
      .loadTest()
      .then((s) => {
        setStatus(s);
        setPollError(null);
        if (!pending.current) setConcurrency(s.concurrency);
      })
      .catch((e) => setPollError(`Lost contact with the backend: ${e.message}`));
  }, 1000);

  usePoll(() => {
    api.warehouseStatus().then(setWarehouses).catch(() => {});
  }, 5000);

  const act = async (fn: () => Promise<LoadTestStatus>) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await fn());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const onConcurrency = (n: number) => {
    setConcurrency(n);
    pending.current = true;
    clearTimeout(debounce.current);
    debounce.current = setTimeout(async () => {
      await act(() => api.updateLoadTest({ concurrency: n }));
      pending.current = false;
    }, 200);
  };

  const notConfigured = warehouses && TARGETS.some((t) => !warehouses[t].configured);
  const max = status?.maxConcurrency ?? 500;

  return (
    <div className="page wide">
      <div className="toolbar">
        {TARGETS.map((t) => (
          <WarehouseIndicator key={t} target={t} status={warehouses?.[t]} active={status?.target === t || status?.target === 'both'} />
        ))}
        <div className="card target-toggle">
          <span className="control-label">Submit queries to</span>
          <div className="segmented" role="radiogroup" aria-label="Target warehouse">
            {MODES.map(({ mode, label, swatches }) => (
              <button
                key={mode}
                role="radio"
                aria-checked={status?.target === mode}
                className={status?.target === mode ? 'selected' : ''}
                title={mode === 'both' ? 'Half the concurrent queries go to each warehouse' : undefined}
                onClick={() => act(() => api.updateLoadTest({ target: mode }))}
              >
                <span className="swatches">
                  {swatches.map((t) => (
                    <span key={t} className="swatch" style={{ background: SERIES_COLOR[t] }} />
                  ))}
                </span>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {notConfigured && (
        <p className="error">
          Both warehouses must be configured before running a test.{' '}
          <button className="link" onClick={onOpenSetup}>
            Open setup
          </button>
        </p>
      )}

      <section className="card controls">
        <div className="slider">
          <span className="control-label slider-head">
            <label htmlFor="concurrency-input">Concurrent queries</label>
            <ConcurrencyInput id="concurrency-input" value={concurrency} max={max} onCommit={onConcurrency} />
            {status?.target === 'both' && concurrency != null && (
              <span className="split">
                {TARGET_LABEL.rt} {Math.ceil(concurrency / 2)} · {TARGET_LABEL.serverless} {Math.floor(concurrency / 2)}
              </span>
            )}
          </span>
          <input
            type="range"
            min={1}
            max={max}
            value={concurrency ?? 1}
            aria-label="Concurrent queries"
            onChange={(e) => onConcurrency(Number(e.target.value))}
          />
          <span className="range-ends">
            <span>1</span>
            <span>{max}</span>
          </span>
        </div>
        <div className="run">
          {status?.running ? (
            <button onClick={() => act(api.stopLoadTest)} disabled={busy}>
              Stop
            </button>
          ) : (
            <button onClick={() => act(api.startLoadTest)} disabled={busy || !!notConfigured}>
              Start load test
            </button>
          )}
          <span className="hint">
            {status?.running ? `${status.inflight} in flight · ${status.activeWorkers} workers` : 'Idle'}
          </span>
        </div>
        {(error || pollError) && <p className="error">{error ?? pollError}</p>}
        {status?.startedAt && <CacheCheckLine check={status.cacheCheck} />}
      </section>

      <div className="charts">
        <ChartCard
          title="Queries per second"
          series={status?.series ?? []}
          metric="Qps"
          unit="QPS"
          summary={status && TARGETS.map((t) => `${TARGET_LABEL[t]}: ${status.totals[t].completed} ok, ${status.totals[t].errors} errors`).join(' · ')}
        />
        <ChartCard
          title="Average latency per query"
          series={status?.series ?? []}
          metric="Latency"
          unit="ms"
          summary={
            status &&
            TARGETS.map((t) => `${TARGET_LABEL[t]}: p50 ${fmtMs(status.totals[t].p50)}, p95 ${fmtMs(status.totals[t].p95)}`).join(' · ')
          }
        />
      </div>

      <section className="card">
        <h2>Sample queries</h2>
        <p className="hint table-note">SQL shown as rendered; each statement is sent wrapped as <code>{'SELECT * FROM (…) WHERE rand() >= 0'}</code> so it can't be served from the result cache.</p>
        <SampleTable rows={status?.recent ?? []} locked={!!status?.running} />
      </section>
    </div>
  );
}

type SortKey = 'finishedAt' | 'target' | 'name' | 'latencyMs' | 'rows' | 'ok';
const COLUMNS: { key: SortKey | null; label: string; num?: boolean }[] = [
  { key: 'finishedAt', label: 'Finished' },
  { key: 'target', label: 'Warehouse' },
  { key: 'name', label: 'Query' },
  { key: null, label: 'SQL' },
  { key: 'latencyMs', label: 'Latency', num: true },
  { key: 'rows', label: 'Rows', num: true },
  { key: 'ok', label: 'Status' },
];
const DEFAULT_SORT = { key: 'finishedAt' as SortKey, dir: 'desc' as 'asc' | 'desc' };
const NO_FILTERS = { text: '', target: '', name: '', status: '' };

function sortValue(q: QueryRecord, key: SortKey): number | string {
  if (key === 'target') return TARGET_LABEL[q.target];
  if (key === 'ok') return q.ok ? 1 : 0;
  if (key === 'rows') return q.rows ?? -1;
  return q[key];
}

// Sorting and filtering only apply while idle; a running test replaces the rows every second.
function SampleTable({ rows, locked }: { rows: QueryRecord[]; locked: boolean }) {
  const [sort, setSort] = useState(DEFAULT_SORT);
  const [filters, setFilters] = useState(NO_FILTERS);
  const names = useMemo(() => [...new Set(rows.map((r) => r.name))].sort(), [rows]);

  const shown = useMemo(() => {
    if (locked) return rows;
    const text = filters.text.trim().toLowerCase();
    const out = rows.filter(
      (q) =>
        (!filters.target || q.target === filters.target) &&
        (!filters.name || q.name === filters.name) &&
        (!filters.status || (filters.status === 'ok') === q.ok) &&
        (!text || q.name.toLowerCase().includes(text) || q.sql.toLowerCase().includes(text) || (q.error ?? '').toLowerCase().includes(text)),
    );
    const dir = sort.dir === 'asc' ? 1 : -1;
    return out.sort((a, b) => {
      const x = sortValue(a, sort.key);
      const y = sortValue(b, sort.key);
      return (x < y ? -1 : x > y ? 1 : 0) * dir || b.finishedAt - a.finishedAt;
    });
  }, [rows, locked, sort, filters]);

  const setFilter = (k: keyof typeof NO_FILTERS, v: string) => setFilters((f) => ({ ...f, [k]: v }));
  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'name' || key === 'target' ? 'asc' : 'desc' }));
  const customized = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS) || sort.key !== DEFAULT_SORT.key || sort.dir !== DEFAULT_SORT.dir;

  return (
    <>
      <div className={`table-filters ${locked ? 'locked' : ''}`}>
        <input
          type="search"
          placeholder="Search query, SQL or error…"
          value={filters.text}
          disabled={locked}
          onChange={(e) => setFilter('text', e.target.value)}
          aria-label="Search samples"
        />
        <select value={filters.target} disabled={locked} onChange={(e) => setFilter('target', e.target.value)} aria-label="Filter by warehouse">
          <option value="">All warehouses</option>
          {TARGETS.map((t) => (
            <option key={t} value={t}>
              {TARGET_LABEL[t]}
            </option>
          ))}
        </select>
        <select value={filters.name} disabled={locked} onChange={(e) => setFilter('name', e.target.value)} aria-label="Filter by query">
          <option value="">All queries</option>
          {names.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <select value={filters.status} disabled={locked} onChange={(e) => setFilter('status', e.target.value)} aria-label="Filter by status">
          <option value="">Any status</option>
          <option value="ok">OK</option>
          <option value="error">Errors</option>
        </select>
        {!locked && customized && (
          <button className="link" onClick={() => { setFilters(NO_FILTERS); setSort(DEFAULT_SORT); }}>
            Reset
          </button>
        )}
        <span className="hint">
          {locked ? 'Stop the load test to sort and filter.' : `Showing ${shown.length} of ${rows.length} samples`}
        </span>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {COLUMNS.map((c) => {
                const active = !locked && c.key === sort.key;
                return (
                  <th
                    key={c.label}
                    className={c.num ? 'num' : undefined}
                    aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  >
                    {c.key && !locked ? (
                      <button className={`sort ${active ? 'active' : ''}`} onClick={() => toggleSort(c.key!)}>
                        {c.label}
                        <span className="sort-icon" aria-hidden>
                          {active ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}
                        </span>
                      </button>
                    ) : (
                      c.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {!rows.length && (
              <tr>
                <td colSpan={7} className="empty">
                  No queries yet. Start a load test to see submitted queries here.
                </td>
              </tr>
            )}
            {rows.length > 0 && !shown.length && (
              <tr>
                <td colSpan={7} className="empty">
                  No samples match these filters.
                </td>
              </tr>
            )}
            {shown.map((q, i) => (
              <tr key={`${q.finishedAt}-${q.target}-${i}`}>
                <td className="mono">{new Date(q.finishedAt).toLocaleTimeString()}</td>
                <td>
                  <span className="swatch" style={{ background: SERIES_COLOR[q.target] }} />
                  {TARGET_LABEL[q.target]}
                </td>
                <td>{q.name}</td>
                <td className="mono sql" title={q.sql}>
                  {q.sql}
                </td>
                <td className="num">{q.latencyMs.toLocaleString()} ms</td>
                <td className="num">{q.rows ?? '—'}</td>
                <td>
                  {q.ok ? (
                    <span className="status-text good">✓ OK</span>
                  ) : (
                    <span className="status-text critical" title={q.error}>
                      ✕ {q.error}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// Applies valid values as you type; anything out of range is clamped when the box loses focus.
function ConcurrencyInput({ id, value, max, onCommit }: { id: string; value: number | null; max: number; onCommit: (n: number) => void }) {
  const [text, setText] = useState(value == null ? '' : String(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(value == null ? '' : String(value));
  }, [value]);

  const parse = (t: string) => (/^\d+$/.test(t.trim()) ? Number(t.trim()) : null);
  const commitClamped = () => {
    const n = parse(text);
    const clamped = n == null ? value ?? 1 : Math.min(max, Math.max(1, n));
    setText(String(clamped));
    if (clamped !== value) onCommit(clamped);
  };

  return (
    <input
      id={id}
      className="concurrency-input"
      type="number"
      inputMode="numeric"
      min={1}
      max={max}
      step={1}
      value={text}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        commitClamped();
      }}
      onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
      onChange={(e) => {
        setText(e.target.value);
        const n = parse(e.target.value);
        if (n != null && n >= 1 && n <= max && n !== value) onCommit(n);
      }}
    />
  );
}

function CacheCheckLine({ check }: { check: LoadTestStatus['cacheCheck'] }) {
  const hits = TARGETS.reduce((n, t) => n + check[t].hits, 0);
  const checked = TARGETS.reduce((n, t) => n + check[t].checked, 0);
  const state = check.error ? 'warning' : hits > 0 ? 'critical' : checked > 0 ? 'good' : 'neutral';
  const icon = { warning: '!', critical: '✕', good: '✓', neutral: '…' }[state];
  return (
    <p className="cache-check" title="Every statement is wrapped with a non-deterministic filter so it can't be served from the result cache; query history confirms it.">
      <span className={`status-text ${state}`}>
        {icon} Result cache {hits > 0 ? `${hits} hit${hits === 1 ? '' : 's'}` : checked > 0 ? 'bypassed' : 'checking'}
      </span>
      <span className="hint">
        {TARGETS.map((t) => `${TARGET_LABEL[t]}: ${check[t].hits} hits / ${check[t].checked.toLocaleString()} checked`).join(' · ')}
        {check.pending > 0 && ` · ${check.pending.toLocaleString()} awaiting query history`}
        {check.error && ` · ${check.error}`}
      </span>
    </p>
  );
}

const fmtMs = (v: number | null) => (v == null ? '—' : `${v.toLocaleString()} ms`);
const fmtTime = (t: number) => new Date(t).toLocaleTimeString([], { minute: '2-digit', second: '2-digit' });

const STATE_STYLE: Record<string, { cls: string; icon: string; label: string }> = {
  RUNNING: { cls: 'good', icon: '●', label: 'Running' },
  STARTING: { cls: 'warning', icon: '◐', label: 'Starting' },
  STOPPING: { cls: 'warning', icon: '◑', label: 'Stopping' },
  STOPPED: { cls: 'neutral', icon: '○', label: 'Stopped' },
  DELETING: { cls: 'critical', icon: '✕', label: 'Deleting' },
  DELETED: { cls: 'critical', icon: '✕', label: 'Deleted' },
};

function WarehouseIndicator({ target, status, active }: { target: Target; status?: WarehouseStatus; active: boolean }) {
  let state = { cls: 'neutral', icon: '…', label: 'Checking' };
  let detail = '';
  if (status && !status.configured) {
    state = { cls: 'neutral', icon: '—', label: 'Not configured' };
  } else if (status?.configured) {
    state = STATE_STYLE[status.state] ?? { cls: 'critical', icon: '!', label: status.error ? 'Unreachable' : status.state };
    detail = status.error ?? [status.name, status.type].filter(Boolean).join(' · ');
  }
  const sizing = status?.configured ? status.sizing : undefined;
  const running = status?.configured && status.state === 'RUNNING';
  return (
    <div className={`card indicator ${active ? 'active' : ''}`} style={{ borderTopColor: SERIES_COLOR[target] }}>
      <span className="control-label">{TARGET_LABEL[target]}</span>
      <span className={`status-text ${state.cls}`}>
        <span aria-hidden>{state.icon}</span> {state.label}
      </span>
      <span className="hint ellipsis" title={detail}>
        {detail}
      </span>
      {sizing && <SizingLines sizing={sizing} running={!!running} />}
    </div>
  );
}

const fmtDbu = (v: number) => (Number.isInteger(v) ? v.toLocaleString() : v.toFixed(1));
const fmtClock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function LastEvent({ event }: { event: ScaleEvent | null }) {
  if (!event) return null;
  const verb = { SCALED_UP: 'scaled up', SCALED_DOWN: 'scaled down' }[event.type] ?? event.type.toLowerCase().replace(/_/g, ' ');
  return <>Last {verb} {fmtClock(event.at)}</>;
}

function SizingLines({ sizing: s, running }: { sizing: WarehouseSizing; running: boolean }) {
  if (s.model === 'dbu') {
    return (
      <div className="sizing" title="Current size from the warehouse's scaling events, the same source as the Monitoring tab's 'Current size (DBU/h)' chart. List-rate DBUs; RT's 30% promotional reduction applies at billing.">
        <span>
          Now <strong>{s.currentDbu != null ? `${fmtDbu(s.currentDbu)} DBU/h` : '—'}</strong>
          {running && s.currentDbu != null && (
            <span className={`scale-tag ${s.autoscaled ? 'up' : ''}`}>{s.autoscaled ? 'Autoscaled' : 'At base size'}</span>
          )}
        </span>
        <span className="hint">
          Query size {s.querySize}
          {s.baseDbu != null && ` (base ${s.baseDbu} DBU/h)`} · autoscales up to {s.maxDbu != null ? `${s.maxDbu.toLocaleString()} DBU/h` : '—'}
        </span>
        <span className="hint">
          {s.error ? <span title={s.error}>Scaling data unavailable</span> : running ? <LastEvent event={s.lastEvent} /> : 'Stopped · 0 DBU/h'}
        </span>
      </div>
    );
  }
  const extra = s.clusters != null ? s.clusters - s.minClusters : 0;
  return (
    <div className="sizing" title="Live active clusters from the warehouse stats API, matching the Monitoring tab's cluster chart. DBU/h is estimated from the serverless list rate per cluster.">
      <span>
        <strong>{running && s.clusters != null ? `${s.clusters} × ${s.clusterSize}` : s.clusterSize}</strong> ·{' '}
        {s.minClusters === s.maxClusters ? `${s.minClusters} cluster fixed` : `${s.minClusters}–${s.maxClusters} clusters`}
        {running && s.clusters != null && (
          <span className={`scale-tag ${s.autoscaled ? 'up' : ''}`}>{s.autoscaled ? `Autoscaled +${extra}` : 'At minimum'}</span>
        )}
      </span>
      {s.estDbuPerHour != null && (
        <span>
          Est. <strong>{running ? s.estDbuPerHour.toLocaleString() : 0} DBU/h</strong>
          <span className="hint">
            {' '}
            · {s.dbuPerCluster}/cluster · range {s.minDbuPerHour}–{s.maxDbuPerHour}
          </span>
        </span>
      )}
      <span className="hint">
        {s.error ? (
          <span title={s.error}>Scaling data unavailable</span>
        ) : running ? (
          <>
            {s.runningQueries != null && `${s.runningQueries} running · ${s.queuedQueries} queued · `}
            <LastEvent event={s.lastEvent} />
          </>
        ) : (
          'Stopped · 0 DBU/h'
        )}
      </span>
    </div>
  );
}

function ChartCard({
  title,
  series,
  metric,
  unit,
  summary,
}: {
  title: string;
  series: SeriesPoint[];
  metric: 'Qps' | 'Latency';
  unit: string;
  summary?: string | null;
}) {
  const lastIndex = (key: keyof SeriesPoint) => {
    // Only label lines that reach the right edge; a series that went idle stays unlabeled.
    for (let i = series.length - 1; i >= series.length - 3 && i >= 0; i--) if (series[i][key] != null) return i;
    return -1;
  };

  return (
    <section className="card chart">
      <h2>
        {title} <span className="unit">({unit})</span>
      </h2>
      <div className="chart-body">
        <ResponsiveContainer width="100%" height={260}>
          <LineChart data={series} margin={{ top: 8, right: 56, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="#e1e0d9" vertical={false} />
            <XAxis
              dataKey="t"
              type="number"
              domain={['dataMin', 'dataMax']}
              tickFormatter={fmtTime}
              stroke="#c3c2b7"
              tick={{ fill: '#52514e', fontSize: 12 }}
              tickLine={false}
              minTickGap={40}
            />
            <YAxis
              stroke="#c3c2b7"
              tick={{ fill: '#52514e', fontSize: 12 }}
              tickLine={false}
              axisLine={false}
              width={48}
              allowDecimals={false}
            />
            <Tooltip
              labelFormatter={(t) => new Date(t as number).toLocaleTimeString()}
              formatter={(v, name) => [v == null ? '—' : `${Number(v).toLocaleString()} ${unit}`, name]}
              cursor={{ stroke: '#c3c2b7', strokeWidth: 1 }}
              contentStyle={{ borderRadius: 6, borderColor: '#dde1e6', fontSize: 13 }}
            />
            <Legend verticalAlign="top" align="right" height={28} iconType="plainline" wrapperStyle={{ fontSize: 12, color: '#52514e' }} />
            {TARGETS.map((t) => {
              const key = `${t}${metric}` as keyof SeriesPoint;
              const last = lastIndex(key);
              return (
                <Line
                  key={t}
                  dataKey={key}
                  name={TARGET_LABEL[t]}
                  stroke={SERIES_COLOR[t]}
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4, stroke: '#fcfcfb', strokeWidth: 2 }}
                  isAnimationActive={false}
                  connectNulls={false}
                  label={(p: { index?: number; x?: number | string; y?: number | string; value?: unknown }) =>
                    p.index === last && p.value != null ? (
                      <text key={`l-${t}`} x={Number(p.x) + 6} y={Number(p.y) + 4} fontSize={12} fill="#0b0b0b">
                        {Number(p.value).toLocaleString()}
                      </text>
                    ) : (
                      <g key={`l-${t}-${p.index}`} />
                    )
                  }
                />
              );
            })}
          </LineChart>
        </ResponsiveContainer>
      </div>
      {summary && <p className="hint">{summary}</p>}
    </section>
  );
}
