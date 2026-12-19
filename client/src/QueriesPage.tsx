import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { api, type AppConfig, type ParamType, type QueryDef, type QueryParam, type QueryTestResponse, type RenderedQuery, type Target, type TestResult } from './api';

const TARGET_LABEL: Record<Target, string> = { rt: 'Lakehouse//RT', serverless: 'Serverless SQL' };
const SERIES_COLOR: Record<Target, string> = { rt: '#2a78d6', serverless: '#eb6834' };

const PLACEHOLDER_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
const placeholders = (sql: string) => [...new Set([...sql.matchAll(PLACEHOLDER_RE)].map((m) => m[1]))];

const TYPE_SHORT: Record<ParamType, string> = { range: 'range', select: 'single list', multiselect: 'multi list', daterange: 'date range' };

const TYPE_LABEL: Record<ParamType, string> = {
  range: 'Range (min / max)',
  select: 'Single selection list',
  multiselect: 'Multi-selection list',
  daterange: 'Date range',
};

function newParam(name = ''): QueryParam {
  return { name, type: 'range', min: 0, max: 100, integer: true };
}

function newQuery(n: number): QueryDef {
  return { id: crypto.randomUUID(), name: `Query ${n}`, enabled: true, sql: 'SELECT {{value}} AS value', params: [newParam('value')] };
}

function convertParam(p: QueryParam, type: ParamType): QueryParam {
  if (type === 'daterange') {
    const y = new Date().getFullYear();
    return { name: p.name, type, min: `${y}-01-01`, max: `${y}-12-31` };
  }
  if (type === 'range') return { name: p.name, type, min: p.min ?? 0, max: p.max ?? 100, integer: p.integer ?? true };
  const values = p.values ?? [];
  const base = { name: p.name, type, valueType: p.valueType ?? 'string', values };
  return type === 'select' ? base : { ...base, minCount: p.minCount ?? 1, maxCount: p.maxCount ?? Math.max(1, values.length) };
}

export default function QueriesPage({ onOpenSetup }: { onOpenSetup: () => void }) {
  const [queries, setQueries] = useState<QueryDef[] | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [savedJson, setSavedJson] = useState('');
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.getConfig().then(setConfig).catch(() => {});
    api
      .queries()
      .then((q) => {
        setQueries(q);
        setSavedJson(JSON.stringify(q));
      })
      .catch((e) => setStatus({ kind: 'error', text: e.message }));
  }, []);

  const dirty = queries != null && JSON.stringify(queries) !== savedJson;

  const update = (id: string, patch: Partial<QueryDef>) =>
    setQueries((qs) => qs!.map((q) => (q.id === id ? { ...q, ...patch } : q)));

  const save = async () => {
    setSaving(true);
    setStatus(null);
    try {
      const saved = await api.saveQueries(queries!);
      setQueries(saved);
      setSavedJson(JSON.stringify(saved));
      setStatus({ kind: 'ok', text: 'Queries saved. A running load test picks up changes immediately.' });
    } catch (e) {
      setStatus({ kind: 'error', text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  if (!queries) return <div className="page">{status ? <p className="error">{status.text}</p> : <p className="hint">Loading…</p>}</div>;

  const enabledCount = queries.filter((q) => q.enabled).length;

  return (
    <div className="page">
      <section className="card namespace">
        <div className="grid">
          <label>
            Catalog
            <input value={config?.catalog || ''} placeholder="Not set" readOnly tabIndex={-1} />
          </label>
          <label>
            Schema
            <input value={config?.schema || ''} placeholder="Not set" readOnly tabIndex={-1} />
          </label>
        </div>
        <p className="hint">
          {config && !config.catalog && !config.schema
            ? 'No default namespace is set, so table names must be fully qualified (catalog.schema.table). '
            : 'Every query runs with this default namespace, so unqualified table names resolve here; fully-qualified names still work. '}
          <button className="link" onClick={onOpenSetup}>
            Change in Setup
          </button>
        </p>
      </section>

      <p className="hint">
        Write SQL with <code>{'{{name}}'}</code> placeholders and define how each parameter is generated. Each load-test query
        picks one enabled query at random and fills in fresh parameter values. Multi-selection values render as a comma list, e.g.{' '}
        <code>{'WHERE store IN ({{stores}})'}</code>. Date ranges render as <code>DATE'YYYY-MM-DD'</code>, and a date can be set to
        always fall after another date parameter, e.g. <code>{'order_date BETWEEN {{start}} AND {{end}}'}</code>.
      </p>

      {queries.map((q) => (
        <QueryEditor
          key={q.id}
          query={q}
          onChange={(patch) => update(q.id, patch)}
          onDelete={() => setQueries((qs) => qs!.filter((x) => x.id !== q.id))}
        />
      ))}

      <div className="actions sticky-actions">
        <button className="secondary" onClick={() => setQueries((qs) => [...qs!, newQuery(qs!.length + 1)])}>
          + Add query
        </button>
        <button onClick={save} disabled={saving || !dirty}>
          {saving ? 'Saving…' : 'Save queries'}
        </button>
        <span className="hint">
          {enabledCount} of {queries.length} enabled{dirty ? ' · unsaved changes' : ''}
        </span>
        {status && <span className={status.kind === 'ok' ? 'success' : 'error'}>{status.text}</span>}
      </div>
    </div>
  );
}

function QueryEditor({
  query,
  onChange,
  onDelete,
}: {
  query: QueryDef;
  onChange: (patch: Partial<QueryDef>) => void;
  onDelete: () => void;
}) {
  const [preview, setPreview] = useState<RenderedQuery[] | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [test, setTest] = useState<QueryTestResponse | null>(null);
  const [testing, setTesting] = useState(false);
  const [open, setOpen] = useState({ params: true, preview: true, test: true });
  const toggle = (k: keyof typeof open) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const expand = (k: keyof typeof open) => setOpen((o) => ({ ...o, [k]: true }));

  const used = useMemo(() => placeholders(query.sql), [query.sql]);
  const defined = query.params.map((p) => p.name);
  const missing = used.filter((n) => !defined.includes(n));
  const unused = defined.filter((n) => n && !used.includes(n));

  // Renaming or removing a date param keeps "must be after" references in sync.
  const setParam = (i: number, p: QueryParam) => {
    const old = query.params[i];
    const renamed = old.name !== p.name && old.type === 'daterange' ? old.name : null;
    const retyped = old.type === 'daterange' && p.type !== 'daterange' ? old.name : null;
    onChange({
      params: query.params.map((x, j) => {
        if (j === i) return p;
        if (renamed && x.after === renamed) return { ...x, after: p.name || undefined };
        if (retyped && x.after === retyped) return { ...x, after: undefined };
        return x;
      }),
    });
  };
  const removeParam = (i: number) => {
    const name = query.params[i].name;
    onChange({
      params: query.params.filter((_, j) => j !== i).map((x) => (x.after && x.after === name ? { ...x, after: undefined } : x)),
    });
  };

  const runPreview = async () => {
    setPreviewError(null);
    try {
      setPreview(await api.previewQuery(query));
      expand('preview');
    } catch (e) {
      setPreview(null);
      setPreviewError((e as Error).message);
    }
  };

  const runTest = async () => {
    setPreviewError(null);
    setTesting(true);
    try {
      setTest(await api.testQuery(query));
      expand('test');
    } catch (e) {
      setTest(null);
      setPreviewError((e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className={`card query-card ${query.enabled ? '' : 'disabled'}`}>
      <div className="query-head">
        <input className="query-name" value={query.name} onChange={(e) => onChange({ name: e.target.value })} aria-label="Query name" />
        <label className="checkbox">
          <input type="checkbox" checked={query.enabled} onChange={(e) => onChange({ enabled: e.target.checked })} />
          Enabled
        </label>
        <button className="secondary danger" onClick={onDelete}>
          Delete
        </button>
      </div>

      <label>
        SQL
        <textarea
          className="mono"
          rows={Math.min(12, Math.max(3, query.sql.split('\n').length + 1))}
          value={query.sql}
          spellCheck={false}
          onChange={(e) => onChange({ sql: e.target.value })}
        />
      </label>
      {missing.length > 0 && (
        <p className="error">
          No parameter defined for {missing.map((m) => `{{${m}}}`).join(', ')}.{' '}
          <button className="link" onClick={() => onChange({ params: [...query.params, ...missing.map((m) => newParam(m))] })}>
            Add {missing.length > 1 ? 'them' : 'it'}
          </button>
        </p>
      )}
      {unused.length > 0 && <p className="hint">Not used in SQL: {unused.join(', ')}</p>}

      <Collapsible
        title={`Parameters (${query.params.length})`}
        summary={query.params.map((p) => `${p.name || '(unnamed)'}: ${TYPE_SHORT[p.type]}`).join(' · ')}
        open={open.params}
        onToggle={() => toggle('params')}
      >
        {query.params.length === 0 && <p className="hint">No parameters. This query runs as written.</p>}
        <div className="params">
          {query.params.map((p, i) => (
            <ParamEditor
              key={i}
              param={p}
              dateParamNames={query.params.filter((x, j) => j !== i && x.type === 'daterange' && x.name).map((x) => x.name)}
              onChange={(np) => setParam(i, np)}
              onRemove={() => removeParam(i)}
            />
          ))}
        </div>
      </Collapsible>

      <div className="actions">
        <button
          className="secondary"
          onClick={() => {
            onChange({ params: [...query.params, newParam()] });
            expand('params');
          }}
        >
          + Add parameter
        </button>
        <button className="secondary" onClick={runPreview}>
          Preview
        </button>
        <button className="secondary" onClick={runTest} disabled={testing}>
          {testing ? 'Testing…' : 'Test'}
        </button>
        <span className="hint">Test runs one rendering on both warehouses.</span>
      </div>
      {previewError && <p className="error">{previewError}</p>}
      {preview && (
        <Collapsible
          title="Preview"
          summary={`${preview.length} sample renderings`}
          open={open.preview}
          onToggle={() => toggle('preview')}
        >
          <div className="preview">
            {preview.map((r, i) => (
              <pre key={i} className="mono">
                {r.sql}
              </pre>
            ))}
          </div>
        </Collapsible>
      )}
      {test && (
        <Collapsible
          title="Test results"
          summary={(['rt', 'serverless'] as Target[])
            .map((t) => {
              const r = test.results[t];
              return `${TARGET_LABEL[t]}: ${r.ok ? `${r.elapsedMs.toLocaleString()} ms` : 'failed'}`;
            })
            .join(' · ')}
          open={open.test}
          onToggle={() => toggle('test')}
        >
          <div className="preview">
            <span className="hint">Executed SQL (wrapped so the result cache can't be used)</span>
            <pre className="mono">{test.executedSql}</pre>
            <div className="grid">
              {(['rt', 'serverless'] as Target[]).map((t) => (
                <TestResultPanel key={t} target={t} result={test.results[t]} />
              ))}
            </div>
          </div>
        </Collapsible>
      )}
    </section>
  );
}

function Collapsible({
  title,
  summary,
  open,
  onToggle,
  children,
}: {
  title: string;
  summary?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="collapsible">
      <button className="collapse-toggle" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        <span className="chevron" aria-hidden>
          {open ? '▾' : '▸'}
        </span>
        <span className="collapse-title">{title}</span>
        {!open && summary && <span className="collapse-summary">{summary}</span>}
      </button>
      {open && <div id={id} className="collapse-body">{children}</div>}
    </div>
  );
}

function TestResultPanel({ target, result }: { target: Target; result: TestResult }) {
  return (
    <div className={`result ${result.ok ? 'ok' : 'fail'}`} style={{ borderTop: `4px solid ${SERIES_COLOR[target]}` }}>
      <div className="result-head">
        <strong>{TARGET_LABEL[target]}</strong>
        {result.ok ? (
          <span className="status-text good">
            ✓ {result.elapsedMs.toLocaleString()} ms · {result.rowCount.toLocaleString()} row{result.rowCount === 1 ? '' : 's'}
          </span>
        ) : (
          <span className="status-text critical">✕ Failed</span>
        )}
      </div>
      {result.ok ? (
        result.columns.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {result.columns.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r, i) => (
                  <tr key={i}>
                    {r.map((v, j) => (
                      <td key={j} className="mono">
                        {v ?? 'NULL'}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {result.rowCount > result.rows.length && (
              <p className="hint">Showing first {result.rows.length} of {result.rowCount.toLocaleString()} rows</p>
            )}
          </div>
        )
      ) : (
        <p>{result.error}</p>
      )}
    </div>
  );
}

function ParamEditor({
  param: p,
  dateParamNames,
  onChange,
  onRemove,
}: {
  param: QueryParam;
  dateParamNames: string[];
  onChange: (p: QueryParam) => void;
  onRemove: () => void;
}) {
  const set = (patch: Partial<QueryParam>) => onChange({ ...p, ...patch });
  const isList = p.type === 'select' || p.type === 'multiselect';

  return (
    <div className="param">
      <div className="param-row">
        <label>
          Name
          <input className="mono" value={p.name} placeholder="param_name" onChange={(e) => set({ name: e.target.value.trim() })} />
        </label>
        <label>
          Type
          <select value={p.type} onChange={(e) => onChange(convertParam(p, e.target.value as ParamType))}>
            {(Object.keys(TYPE_LABEL) as ParamType[]).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </label>

        {p.type === 'daterange' && (
          <>
            <label>
              Start date
              <input type="date" value={String(p.min ?? '')} onChange={(e) => set({ min: e.target.value })} />
            </label>
            <label>
              End date
              <input type="date" value={String(p.max ?? '')} onChange={(e) => set({ max: e.target.value })} />
            </label>
            <label>
              Must be after
              <select
                value={p.after ?? ''}
                onChange={(e) => set({ after: e.target.value || undefined })}
                title="The picked date is always strictly later than the other parameter's picked date"
              >
                <option value="">(no constraint)</option>
                {dateParamNames.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
                {p.after && !dateParamNames.includes(p.after) && <option value={p.after}>{p.after} (missing)</option>}
              </select>
            </label>
          </>
        )}

        {p.type === 'range' && (
          <>
            <label>
              Min
              <input type="number" value={p.min ?? ''} step={p.integer ? 1 : 'any'} onChange={(e) => set({ min: e.target.value })} />
            </label>
            <label>
              Max
              <input type="number" value={p.max ?? ''} step={p.integer ? 1 : 'any'} onChange={(e) => set({ max: e.target.value })} />
            </label>
            <label>
              Values
              <select value={p.integer ? 'integer' : 'decimal'} onChange={(e) => set({ integer: e.target.value === 'integer' })}>
                <option value="integer">Whole numbers</option>
                <option value="decimal">Decimals</option>
              </select>
            </label>
          </>
        )}

        {isList && (
          <label>
            Value type
            <select value={p.valueType ?? 'string'} onChange={(e) => set({ valueType: e.target.value as 'string' | 'number' })}>
              <option value="string">Text (quoted)</option>
              <option value="number">Number</option>
            </select>
          </label>
        )}

        {p.type === 'multiselect' && (
          <>
            <label>
              Min picks
              <input type="number" min={1} step={1} value={p.minCount ?? ''} onChange={(e) => set({ minCount: e.target.value })} />
            </label>
            <label>
              Max picks
              <input type="number" min={1} step={1} value={p.maxCount ?? ''} onChange={(e) => set({ maxCount: e.target.value })} />
            </label>
          </>
        )}

        <button className="secondary danger remove" onClick={onRemove} aria-label={`Remove parameter ${p.name}`}>
          Remove
        </button>
      </div>

      {isList && (
        <ValuesInput values={p.values ?? []} onChange={(values) => set({ values })} />
      )}
    </div>
  );
}

// Keeps the raw text locally so blank lines and trailing whitespace survive while typing.
function ValuesInput({ values, onChange }: { values: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(values.join('\n'));
  useEffect(() => {
    if (text.split('\n').map((v) => v.trim()).filter(Boolean).join('\n') !== values.join('\n')) setText(values.join('\n'));
  }, [values]);
  const count = values.length;
  return (
    <label>
      List values <span className="hint">(one per line · {count} value{count === 1 ? '' : 's'})</span>
      <textarea
        className="mono"
        rows={Math.min(8, Math.max(3, text.split('\n').length))}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange(e.target.value.split('\n').map((v) => v.trim()).filter(Boolean));
        }}
      />
    </label>
  );
}
