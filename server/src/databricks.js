import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const LAUNCH_ERRORS = new Set(['ENOENT', 'ENOEXEC', 'EACCES', 'EBADARCH']);
let cliPromise;

// Uses DATABRICKS_CLI if set; otherwise the first `databricks` on PATH that actually launches,
// so a stray binary for another OS/arch earlier on PATH doesn't break auth.
function resolveCli() {
  cliPromise ??= (async () => {
    if (process.env.DATABRICKS_CLI) return process.env.DATABRICKS_CLI;
    const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
    const tried = [];
    for (const dir of [...new Set(dirs)]) {
      const candidate = path.join(dir, 'databricks');
      try {
        await execFileAsync(candidate, ['--version']);
        if (tried.length) console.warn(`Skipped unusable Databricks CLI ${tried.join(', ')}; using ${candidate}`);
        return candidate;
      } catch (err) {
        if (err.code !== 'ENOENT') tried.push(`${candidate} (${err.code})`);
      }
    }
    throw new Error(`No runnable Databricks CLI found on PATH${tried.length ? `; tried ${tried.join(', ')}` : ''}. Install it or set DATABRICKS_CLI.`);
  })();
  cliPromise.catch(() => (cliPromise = undefined));
  return cliPromise;
}

async function run(args) {
  const cli = await resolveCli();
  try {
    return await execFileAsync(cli, args);
  } catch (err) {
    if (LAUNCH_ERRORS.has(err.code)) {
      const launchErr = new Error(`Cannot run Databricks CLI at "${cli}" (${err.code}). Set DATABRICKS_CLI to a working binary path.`);
      launchErr.launchFailure = true;
      throw launchErr;
    }
    throw err;
  }
}
const tokenCache = new Map();

export async function listProfiles() {
  const { stdout } = await run(['auth', 'profiles', '--skip-validate', '-o', 'json']);
  const parsed = JSON.parse(stdout);
  return (parsed.profiles ?? []).map((p) => ({ name: p.name, host: p.host, authType: p.auth_type }));
}

const tokenInflight = new Map();

async function getToken(cfg) {
  // A PAT in the env overrides CLI auth, for profiles that can't mint OAuth tokens.
  if (process.env.DATABRICKS_TOKEN) return process.env.DATABRICKS_TOKEN;

  const key = cfg.profile || cfg.host;
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  // Concurrent load-test workers must share one CLI call rather than each spawning their own.
  if (!tokenInflight.has(key)) {
    tokenInflight.set(key, fetchToken(cfg, key).finally(() => tokenInflight.delete(key)));
  }
  return tokenInflight.get(key);
}

async function fetchToken(cfg, key) {
  const args = ['auth', 'token', '-o', 'json'];
  if (cfg.profile) args.push('--profile', cfg.profile);
  else args.push('--host', cfg.host);

  let stdout;
  try {
    ({ stdout } = await run(args));
  } catch (err) {
    if (err.launchFailure || !('stderr' in err)) throw err;
    const detail = (err.stderr || err.stdout || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('Warn:'))
      .join(' ');
    throw new Error(
      `Could not get a token from the Databricks CLI${detail ? ` (${detail})` : ''}. ` +
        `Run: databricks auth login ${cfg.profile ? `--profile ${cfg.profile}` : `--host ${cfg.host}`}`,
    );
  }
  const { access_token, expiry } = JSON.parse(stdout);
  const expiresAt = expiry ? Date.parse(expiry) : Date.now() + 30 * 60_000;
  tokenCache.set(key, { token: access_token, expiresAt });
  return access_token;
}

export async function dbFetch(cfg, path, { method = 'GET', body, signal } = {}) {
  if (!cfg.host) throw new Error('Workspace host is not configured');
  const token = await getToken(cfg);
  const res = await fetch(`${cfg.host}${path}`, {
    method,
    signal,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const err = new Error(data.message || `${method} ${path} failed with ${res.status}`);
    err.status = res.status;
    err.errorCode = data.error_code;
    throw err;
  }
  return data;
}

export async function listWarehouses(cfg) {
  const data = await dbFetch(cfg, '/api/2.0/sql/warehouses');
  return (data.warehouses ?? []).map((w) => ({
    id: w.id,
    name: w.name,
    state: w.state,
    size: w.cluster_size,
    type: w.warehouse_type,
    serverless: Boolean(w.enable_serverless_compute),
  }));
}

export async function getWarehouse(cfg, id) {
  const w = await dbFetch(cfg, `/api/2.0/sql/warehouses/${encodeURIComponent(id)}`);
  return {
    id: w.id,
    name: w.name,
    state: w.state,
    size: w.cluster_size,
    type: w.warehouse_type,
    serverless: Boolean(w.enable_serverless_compute),
    numClusters: w.num_clusters ?? 0,
    minClusters: w.min_num_clusters,
    maxClusters: w.max_num_clusters,
    maxDbu: w.max_dbu ?? null,
    activeSessions: w.num_active_sessions ?? null,
  };
}

export async function listCatalogs(cfg) {
  const data = await dbFetch(cfg, '/api/2.1/unity-catalog/catalogs');
  return (data.catalogs ?? []).map((c) => c.name).sort();
}

export async function listSchemas(cfg, catalog) {
  const qs = new URLSearchParams({ catalog_name: catalog });
  const data = await dbFetch(cfg, `/api/2.1/unity-catalog/schemas?${qs}`);
  return (data.schemas ?? []).map((s) => s.name).sort();
}

const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'CANCELED', 'CLOSED']);

export async function executeStatement(cfg, warehouseId, statement, { timeoutMs = 120_000 } = {}) {
  const started = performance.now();
  let res = await dbFetch(cfg, '/api/2.0/sql/statements', {
    method: 'POST',
    body: {
      warehouse_id: warehouseId,
      statement,
      catalog: cfg.catalog || undefined,
      schema: cfg.schema || undefined,
      wait_timeout: '30s',
      on_wait_timeout: 'CONTINUE',
      disposition: 'INLINE',
      format: 'JSON_ARRAY',
    },
  });

  while (!TERMINAL.has(res.status?.state)) {
    if (performance.now() - started > timeoutMs) {
      await dbFetch(cfg, `/api/2.0/sql/statements/${res.statement_id}/cancel`, { method: 'POST' }).catch(() => {});
      throw new Error(`Statement timed out after ${timeoutMs} ms`);
    }
    await new Promise((r) => setTimeout(r, 250));
    res = await dbFetch(cfg, `/api/2.0/sql/statements/${res.statement_id}`);
  }

  const elapsedMs = Math.round(performance.now() - started);
  if (res.status.state !== 'SUCCEEDED') {
    throw new Error(res.status.error?.message || `Statement ${res.status.state}`);
  }
  return {
    statementId: res.statement_id,
    elapsedMs,
    columns: (res.manifest?.schema?.columns ?? []).map((c) => c.name),
    rows: res.result?.data_array ?? [],
  };
}
