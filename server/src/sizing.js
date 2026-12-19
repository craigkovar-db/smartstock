import { dbFetch } from './databricks.js';

// Serverless SQL DBU/hour per cluster, from the "Serverless DBU consumption by SKU" docs.
// Lakehouse//RT's base rate per query size matches this table (a Small RT idles at 12 DBU/h).
export const DBU_PER_SIZE = {
  '2X-Small': 4,
  'X-Small': 6,
  Small: 12,
  Medium: 24,
  Large: 40,
  'X-Large': 80,
  '2X-Large': 144,
  '3X-Large': 272,
  '4X-Large': 528,
};

const EVENT_LOOKBACK_MS = 14 * 24 * 3_600_000;

// Same endpoint the warehouse Monitoring tab uses for its "Current size (DBU/h)" and cluster
// charts. Events come back newest first, so the first one is the current scale.
async function latestScaleEvent(cfg, id) {
  const end = Date.now();
  const qs = new URLSearchParams({
    'filter_by.time_range.start_time_ms': String(end - EVENT_LOOKBACK_MS),
    'filter_by.time_range.end_time_ms': String(end),
    page_size: '1',
  });
  const d = await dbFetch(cfg, `/api/2.0/sql/history/warehouse-events/${encodeURIComponent(id)}?${qs}`);
  const e = d.events?.[0];
  if (!e) return null;
  return {
    at: e.event_time_ms,
    type: e.event_type.replace('WAREHOUSE_EVENT_TYPE_', ''),
    clusters: e.event_data?.clusters_count ?? null,
    dbu: e.event_data?.current_dbu ?? null,
  };
}

async function liveStats(cfg, id) {
  const d = await dbFetch(cfg, `/api/2.0/sql/warehouses/${encodeURIComponent(id)}/stats`);
  return {
    clusters: d.stats?.num_active_clusters ?? 0,
    running: d.stats?.num_running_commands ?? 0,
    queued: d.stats?.num_queued_commands ?? 0,
  };
}

export async function sizing(cfg, w) {
  const running = w.state === 'RUNNING';
  const [event, stats] = await Promise.all([
    latestScaleEvent(cfg, w.id).catch((err) => ({ error: err.message })),
    w.type === 'REALTIME' || !running ? null : liveStats(cfg, w.id).catch((err) => ({ error: err.message })),
  ]);
  const lastEvent = event && !event.error ? event : null;
  const error = event?.error ?? stats?.error ?? null;
  const base = DBU_PER_SIZE[w.size] ?? null;

  if (w.type === 'REALTIME') {
    const currentDbu = running ? lastEvent?.dbu ?? null : 0;
    return {
      model: 'dbu',
      querySize: w.size,
      maxDbu: w.maxDbu,
      baseDbu: base,
      currentDbu,
      autoscaled: currentDbu != null && base != null && currentDbu > base + 0.5,
      lastEvent,
      error,
    };
  }

  const clusters = running ? (stats && !stats.error ? stats.clusters : lastEvent?.clusters ?? null) : 0;
  return {
    model: 'clusters',
    clusterSize: w.size,
    clusters,
    minClusters: w.minClusters,
    maxClusters: w.maxClusters,
    autoscaled: clusters != null && clusters > w.minClusters,
    dbuPerCluster: base,
    estDbuPerHour: base == null || clusters == null ? null : base * clusters,
    minDbuPerHour: base == null ? null : base * w.minClusters,
    maxDbuPerHour: base == null ? null : base * w.maxClusters,
    runningQueries: stats && !stats.error ? stats.running : null,
    queuedQueries: stats && !stats.error ? stats.queued : null,
    lastEvent,
    error,
  };
}
