import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig, validateConfig } from './config.js';
import { executeStatement, getWarehouse, listCatalogs, listProfiles, listSchemas, listWarehouses } from './databricks.js';
import * as loadtest from './loadtest.js';
import { sizing } from './sizing.js';
import { loadQueries, renderQuery, saveQueries, uncacheable, validateQueries, validateQuery } from './queries.js';

const PORT = Number(process.env.PORT) || 3001;
const app = express();
app.use(express.json());

// Lets the UI browse warehouses/catalogs with unsaved form values.
async function effectiveConfig(query) {
  const saved = await loadConfig();
  return validateConfig({ ...saved, ...(query.profile !== undefined && { profile: query.profile }), ...(query.host !== undefined && { host: query.host }) });
}

app.get('/api/config', async (_req, res) => {
  res.json(await loadConfig());
});

app.put('/api/config', async (req, res) => {
  try {
    res.json(await saveConfig(validateConfig(req.body ?? {})));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/profiles', async (_req, res) => {
  res.json(await listProfiles());
});

app.get('/api/warehouses', async (req, res) => {
  res.json(await listWarehouses(await effectiveConfig(req.query)));
});

app.get('/api/catalogs', async (req, res) => {
  res.json(await listCatalogs(await effectiveConfig(req.query)));
});

app.get('/api/schemas', async (req, res) => {
  if (!req.query.catalog) return res.status(400).json({ error: 'catalog is required' });
  res.json(await listSchemas(await effectiveConfig(req.query), String(req.query.catalog)));
});

app.post('/api/test-connection', async (_req, res) => {
  const cfg = await loadConfig();
  const targets = [
    ['rt', cfg.rtWarehouseId],
    ['serverless', cfg.serverlessWarehouseId],
  ];
  const results = {};
  await Promise.all(
    targets.map(async ([key, id]) => {
      if (!id) return (results[key] = { ok: false, error: 'Warehouse not configured' });
      try {
        const r = await executeStatement(cfg, id, 'SELECT current_catalog() AS catalog, current_schema() AS schema, current_user() AS user');
        const [catalog, schema, user] = r.rows[0] ?? [];
        results[key] = { ok: true, elapsedMs: r.elapsedMs, catalog, schema, user };
      } catch (err) {
        results[key] = { ok: false, error: err.message };
      }
    }),
  );
  res.json(results);
});

app.get('/api/warehouse-status', async (_req, res) => {
  const cfg = await loadConfig();
  const entries = await Promise.all(
    [
      ['rt', cfg.rtWarehouseId],
      ['serverless', cfg.serverlessWarehouseId],
    ].map(async ([key, id]) => {
      if (!id) return [key, { configured: false }];
      try {
        const w = await getWarehouse(cfg, id);
        return [key, { configured: true, ...w, sizing: await sizing(cfg, w) }];
      } catch (err) {
        return [key, { configured: true, id, state: 'UNKNOWN', error: err.message }];
      }
    }),
  );
  res.json(Object.fromEntries(entries));
});

app.get('/api/queries', async (_req, res) => {
  res.json(await loadQueries());
});

app.put('/api/queries', async (req, res) => {
  let list;
  try {
    list = validateQueries(req.body);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  await saveQueries(list);
  loadtest.setQueries(list);
  res.json(list);
});

app.post('/api/queries/preview', (req, res) => {
  try {
    const q = validateQuery(req.body ?? {});
    res.json(Array.from({ length: 3 }, () => renderQuery(q)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

const TEST_ROW_LIMIT = 10;

app.post('/api/queries/test', async (req, res) => {
  let rendered;
  try {
    rendered = renderQuery(validateQuery(req.body ?? {}));
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const cfg = await loadConfig();
  const executedSql = uncacheable(rendered.sql);
  const run = async (warehouseId) => {
    if (!warehouseId) return { ok: false, error: 'Warehouse not configured' };
    try {
      const r = await executeStatement(cfg, warehouseId, executedSql);
      return { ok: true, elapsedMs: r.elapsedMs, columns: r.columns, rowCount: r.rows.length, rows: r.rows.slice(0, TEST_ROW_LIMIT) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  };
  const [rt, serverless] = await Promise.all([run(cfg.rtWarehouseId), run(cfg.serverlessWarehouseId)]);
  res.json({ ...rendered, executedSql, results: { rt, serverless } });
});

app.get('/api/loadtest',(_req, res) => {
  res.json(loadtest.getStatus());
});

app.post('/api/loadtest/start', async (_req, res) => {
  try {
    await loadtest.start();
    res.json(loadtest.getStatus());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/loadtest/stop', (_req, res) => {
  loadtest.stop();
  res.json(loadtest.getStatus());
});

app.put('/api/loadtest/settings', (req, res) => {
  try {
    loadtest.updateSettings(req.body ?? {});
    res.json(loadtest.getStatus());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.use((err, _req, res, _next) => {
  res.status(err.status && err.status < 600 ? err.status : 500).json({ error: err.message });
});

const clientDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
app.use(express.static(clientDist));
app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));

app.listen(PORT, '127.0.0.1', () => {
  console.log(`SmartStock server listening on http://127.0.0.1:${PORT}`);
});
