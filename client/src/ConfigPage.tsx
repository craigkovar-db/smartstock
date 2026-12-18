import { useCallback, useEffect, useState } from 'react';
import { api, type AppConfig, type ConnectionResult, type Profile, type Warehouse } from './api';

const EMPTY: AppConfig = { profile: '', host: '', rtWarehouseId: '', serverlessWarehouseId: '', catalog: '', schema: '' };

export default function ConfigPage() {
  const [cfg, setCfg] = useState<AppConfig>(EMPTY);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [catalogs, setCatalogs] = useState<string[]>([]);
  const [schemas, setSchemas] = useState<string[]>([]);
  const [loadingResources, setLoadingResources] = useState(false);
  const [resourceError, setResourceError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResults, setTestResults] = useState<Record<'rt' | 'serverless', ConnectionResult> | null>(null);

  const set = <K extends keyof AppConfig>(key: K, value: AppConfig[K]) => setCfg((c) => ({ ...c, [key]: value }));

  const loadResources = useCallback(async (c: AppConfig) => {
    if (!c.host && !c.profile) return;
    setLoadingResources(true);
    setResourceError(null);
    try {
      const [wh, cats] = await Promise.all([api.warehouses(c), api.catalogs(c)]);
      setWarehouses(wh);
      setCatalogs(cats);
      if (c.catalog) setSchemas(await api.schemas(c, c.catalog));
    } catch (err) {
      setResourceError((err as Error).message);
    } finally {
      setLoadingResources(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      const [saved, profs] = await Promise.all([api.getConfig(), api.profiles().catch(() => [])]);
      setCfg(saved);
      setProfiles(profs);
      loadResources(saved);
    })();
  }, [loadResources]);

  const onProfileChange = (name: string) => {
    const p = profiles.find((x) => x.name === name);
    setCfg((c) => ({ ...c, profile: name, host: p?.host ?? c.host }));
    setWarehouses([]);
    setCatalogs([]);
    setSchemas([]);
  };

  const onCatalogChange = async (catalog: string) => {
    setCfg((c) => ({ ...c, catalog, schema: '' }));
    setSchemas([]);
    if (!catalog) return;
    try {
      setSchemas(await api.schemas(cfg, catalog));
    } catch (err) {
      setResourceError((err as Error).message);
    }
  };

  const save = async () => {
    setStatus(null);
    try {
      const saved = await api.saveConfig(cfg);
      setCfg(saved);
      setStatus({ kind: 'ok', text: 'Configuration saved.' });
    } catch (err) {
      setStatus({ kind: 'error', text: (err as Error).message });
    }
  };

  const test = async () => {
    setTesting(true);
    setTestResults(null);
    try {
      await save();
      setTestResults(await api.testConnection());
    } catch (err) {
      setStatus({ kind: 'error', text: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="page">
      <section className="card">
        <h2>Workspace</h2>
        <div className="grid">
          <label>
            CLI profile
            <select value={cfg.profile} onChange={(e) => onProfileChange(e.target.value)}>
              <option value="">(none — authenticate by host)</option>
              {profiles.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} — {p.host}
                </option>
              ))}
            </select>
          </label>
          <label>
            Workspace URL
            <input
              value={cfg.host}
              placeholder="https://<workspace>.cloud.databricks.com"
              onChange={(e) => set('host', e.target.value)}
            />
          </label>
        </div>
        <p className="hint">
          Auth uses the Databricks CLI (<code>databricks auth token</code>). If it fails, run{' '}
          <code>databricks auth login {cfg.profile ? `--profile ${cfg.profile}` : '--host <url>'}</code>.
        </p>
        <button className="secondary" onClick={() => loadResources(cfg)} disabled={loadingResources || (!cfg.host && !cfg.profile)}>
          {loadingResources ? 'Loading…' : 'Load warehouses & catalogs'}
        </button>
        {resourceError && <p className="error">{resourceError}</p>}
      </section>

      <section className="card">
        <h2>Warehouses</h2>
        <div className="grid">
          <WarehousePicker
            label="Lakehouse//RT warehouse"
            value={cfg.rtWarehouseId}
            warehouses={warehouses}
            onChange={(v) => set('rtWarehouseId', v)}
          />
          <WarehousePicker
            label="Serverless SQL warehouse"
            value={cfg.serverlessWarehouseId}
            warehouses={warehouses}
            onChange={(v) => set('serverlessWarehouseId', v)}
          />
        </div>
      </section>

      <section className="card">
        <h2>Data</h2>
        <div className="grid">
          <label>
            Catalog
            <ComboInput value={cfg.catalog} options={catalogs} onChange={onCatalogChange} listId="catalogs" />
          </label>
          <label>
            Schema
            <ComboInput value={cfg.schema} options={schemas} onChange={(v) => set('schema', v)} listId="schemas" />
          </label>
        </div>
      </section>

      <div className="actions">
        <button onClick={save}>Save</button>
        <button className="secondary" onClick={test} disabled={testing}>
          {testing ? 'Testing…' : 'Save & test connection'}
        </button>
        {status && <span className={status.kind === 'ok' ? 'success' : 'error'}>{status.text}</span>}
      </div>

      {testResults && (
        <section className="card">
          <h2>Connection test</h2>
          <div className="grid">
            <ResultCard title="Lakehouse//RT" result={testResults.rt} />
            <ResultCard title="Serverless SQL" result={testResults.serverless} />
          </div>
        </section>
      )}
    </div>
  );
}

function WarehousePicker({
  label,
  value,
  warehouses,
  onChange,
}: {
  label: string;
  value: string;
  warehouses: Warehouse[];
  onChange: (v: string) => void;
}) {
  const known = warehouses.some((w) => w.id === value);
  return (
    <label>
      {label}
      <select value={known ? value : ''} onChange={(e) => onChange(e.target.value)} disabled={!warehouses.length}>
        <option value="">{warehouses.length ? 'Select a warehouse…' : 'Load warehouses first, or enter an ID'}</option>
        {warehouses.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name} ({w.type}{w.serverless ? ', serverless' : ''}, {w.size}, {w.state})
          </option>
        ))}
      </select>
      <input value={value} placeholder="Warehouse ID" onChange={(e) => onChange(e.target.value.trim())} />
    </label>
  );
}

function ComboInput({
  value,
  options,
  onChange,
  listId,
}: {
  value: string;
  options: string[];
  onChange: (v: string) => void;
  listId: string;
}) {
  return (
    <>
      <input list={listId} value={value} onChange={(e) => onChange(e.target.value)} />
      <datalist id={listId}>
        {options.map((o) => (
          <option key={o} value={o} />
        ))}
      </datalist>
    </>
  );
}

function ResultCard({ title, result }: { title: string; result: ConnectionResult }) {
  return (
    <div className={`result ${result.ok ? 'ok' : 'fail'}`}>
      <strong>{title}</strong>
      {result.ok ? (
        <ul>
          <li>Round trip: {result.elapsedMs} ms</li>
          <li>Catalog: {result.catalog}</li>
          <li>Schema: {result.schema}</li>
          <li>User: {result.user}</li>
        </ul>
      ) : (
        <p>{result.error}</p>
      )}
    </div>
  );
}
