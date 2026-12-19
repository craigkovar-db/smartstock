export interface AppConfig {
  profile: string;
  host: string;
  rtWarehouseId: string;
  serverlessWarehouseId: string;
  catalog: string;
  schema: string;
}

export interface Profile {
  name: string;
  host: string;
  authType?: string;
}

export interface Warehouse {
  id: string;
  name: string;
  state: string;
  size: string;
  type: string;
  serverless: boolean;
}

export type ConnectionResult =
  | { ok: true; elapsedMs: number; catalog: string; schema: string; user: string }
  | { ok: false; error: string };

export type Target = 'rt' | 'serverless';
export type Mode = Target | 'both';

export interface ScaleEvent {
  at: number;
  type: string;
  clusters: number | null;
  dbu: number | null;
}

export type WarehouseSizing =
  | {
      model: 'dbu';
      querySize: string;
      maxDbu: number | null;
      baseDbu: number | null;
      currentDbu: number | null;
      autoscaled: boolean;
      lastEvent: ScaleEvent | null;
      error: string | null;
    }
  | {
      model: 'clusters';
      clusterSize: string;
      clusters: number | null;
      minClusters: number;
      maxClusters: number;
      autoscaled: boolean;
      dbuPerCluster: number | null;
      estDbuPerHour: number | null;
      minDbuPerHour: number | null;
      maxDbuPerHour: number | null;
      runningQueries: number | null;
      queuedQueries: number | null;
      lastEvent: ScaleEvent | null;
      error: string | null;
    };

export type WarehouseStatus =
  | { configured: false }
  | {
      configured: true;
      id: string;
      name?: string;
      state: string;
      size?: string;
      type?: string;
      serverless?: boolean;
      numClusters?: number;
      sizing?: WarehouseSizing;
      error?: string;
    };

export interface SeriesPoint {
  t: number;
  rtQps: number | null;
  rtLatency: number | null;
  serverlessQps: number | null;
  serverlessLatency: number | null;
}

export interface QueryRecord {
  target: Target;
  name: string;
  sql: string;
  submittedAt: number;
  finishedAt: number;
  latencyMs: number;
  rows?: number;
  ok: boolean;
  error?: string;
  statementId?: string;
}

export interface TargetTotals {
  completed: number;
  errors: number;
  p50: number | null;
  p95: number | null;
}

export interface LoadTestStatus {
  running: boolean;
  target: Mode;
  concurrency: number;
  maxConcurrency: number;
  activeWorkers: number;
  inflight: number;
  startedAt: number | null;
  series: SeriesPoint[];
  totals: Record<Target, TargetTotals>;
  recent: QueryRecord[];
  cacheCheck: CacheCheck;
}

export type CacheCheck = Record<Target, { checked: number; hits: number }> & {
  error: string | null;
  lastCheckedAt: number | null;
  pending: number;
};

export type ParamType = 'range' | 'select' | 'multiselect' | 'daterange';

export interface QueryParam {
  name: string;
  type: ParamType;
  min?: number | string;
  max?: number | string;
  integer?: boolean;
  valueType?: 'string' | 'number';
  values?: string[];
  minCount?: number | string;
  maxCount?: number | string;
  after?: string;
}

export interface QueryDef {
  id: string;
  name: string;
  enabled: boolean;
  sql: string;
  params: QueryParam[];
}

export interface RenderedQuery {
  name: string;
  sql: string;
  values: Record<string, string>;
}

export type TestResult =
  | { ok: true; elapsedMs: number; columns: string[]; rowCount: number; rows: (string | null)[][] }
  | { ok: false; error: string };

export interface QueryTestResponse extends RenderedQuery {
  executedSql: string;
  results: Record<Target, TestResult>;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

const authQuery = (cfg: Pick<AppConfig, 'profile' | 'host'>) =>
  new URLSearchParams({ profile: cfg.profile, host: cfg.host });

export const api = {
  getConfig: () => request<AppConfig>('/api/config'),
  saveConfig: (cfg: AppConfig) => request<AppConfig>('/api/config', { method: 'PUT', body: JSON.stringify(cfg) }),
  profiles: () => request<Profile[]>('/api/profiles'),
  warehouses: (cfg: AppConfig) => request<Warehouse[]>(`/api/warehouses?${authQuery(cfg)}`),
  catalogs: (cfg: AppConfig) => request<string[]>(`/api/catalogs?${authQuery(cfg)}`),
  schemas: (cfg: AppConfig, catalog: string) => {
    const qs = authQuery(cfg);
    qs.set('catalog', catalog);
    return request<string[]>(`/api/schemas?${qs}`);
  },
  queries: () => request<QueryDef[]>('/api/queries'),
  saveQueries: (list: QueryDef[]) => request<QueryDef[]>('/api/queries', { method: 'PUT', body: JSON.stringify(list) }),
  previewQuery: (q: QueryDef) => request<RenderedQuery[]>('/api/queries/preview', { method: 'POST', body: JSON.stringify(q) }),
  testQuery: (q: QueryDef) => request<QueryTestResponse>('/api/queries/test', { method: 'POST', body: JSON.stringify(q) }),
  warehouseStatus: () => request<Record<Target, WarehouseStatus>>('/api/warehouse-status'),
  loadTest: () => request<LoadTestStatus>('/api/loadtest'),
  startLoadTest: () => request<LoadTestStatus>('/api/loadtest/start', { method: 'POST' }),
  stopLoadTest: () => request<LoadTestStatus>('/api/loadtest/stop', { method: 'POST' }),
  updateLoadTest: (settings: Partial<{ target: Mode; concurrency: number }>) =>
    request<LoadTestStatus>('/api/loadtest/settings', { method: 'PUT', body: JSON.stringify(settings) }),
  testConnection: () =>
    request<Record<'rt' | 'serverless', ConnectionResult>>('/api/test-connection', { method: 'POST' }),
};
