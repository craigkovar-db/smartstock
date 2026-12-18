# SmartStock

Local demo app that load tests a **Lakehouse//RT** warehouse against a **Serverless SQL Warehouse**.

- `client/` — React + Vite UI (port 5173, proxies `/api` to the server)
- `server/` — Node/Express backend (port 3001) that calls the Databricks REST APIs

## Prerequisites

- Node 20+
- Databricks CLI, authenticated to your workspace: `databricks auth login --profile <name>`

## Run

```bash
npm install
npm run dev            # http://localhost:5173
```

If the `databricks` on your `PATH` isn't runnable by Node, point the server at a working binary:

```bash
DATABRICKS_CLI=/opt/homebrew/bin/databricks npm run dev
```

## Screens

- **Load Test** (landing page): warehouse status indicators, a target selector (Lakehouse//RT, Serverless SQL, or Both 50/50), a concurrency slider, live QPS and average-latency charts, and a table of sampled queries.
- **Setup**: CLI profile / workspace URL, the RT and serverless warehouse IDs, and the default catalog and schema. **Save & test connection** probes both warehouses.
- **Queries**: parameterized SQL using `{{name}}` placeholders. Parameters can be a numeric range (min/max), a single-selection list, or a multi-selection list (min/max picks, rendered as a comma list for `IN (...)`). **Preview** shows sample renderings; **Test** runs one rendering on both warehouses.

Queries run through the SQL Statement Execution API with the Setup catalog and schema as the default namespace. Settings and queries are saved under `server/data/` (gitignored).

To use a PAT instead of CLI auth, set `DATABRICKS_TOKEN` in the server's environment.
