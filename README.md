# SmartStock

A local demo app that load tests a **Lakehouse//RT** (real-time) SQL warehouse against a **Serverless SQL warehouse** with the same parameterized queries, and shows throughput, latency, and warehouse scaling side by side.

- `client/`: React + Vite UI on port 5173. It proxies `/api` to the server.
- `server/`: Node/Express backend on port 3001. It runs the load test and calls the Databricks REST APIs using your Databricks CLI login.

```
Browser (React) ──/api──▶ Node backend ──HTTPS──▶ Databricks workspace
                            │                    ├─ SQL Statement Execution API  (queries)
                            │                    ├─ SQL Warehouses API           (state, size, stats)
                            │                    ├─ Warehouse events             (scaling: clusters, DBU/h)
                            │                    └─ Query History API            (result-cache check)
                            └─ databricks auth token (CLI) for OAuth tokens
```

## Contents

- [Prerequisites](#prerequisites)
- [Quick start](#quick-start)
- [Views](#views)
  - [Load Test](#load-test)
  - [Setup](#setup)
  - [Queries](#queries)
- [Example queries](#example-queries)
- [How measurements work](#how-measurements-work)
- [Configuration reference](#configuration-reference)
- [Backend API](#backend-api)
- [Troubleshooting](#troubleshooting)
- [Limitations](#limitations)

## Prerequisites

- **Node 20+**
- **Databricks CLI**, authenticated to your workspace:
  ```bash
  databricks auth login --host https://<workspace>.cloud.databricks.com --profile <name>
  ```
- **Two SQL warehouses** in the same workspace:
  - a **Lakehouse//RT** warehouse (type `REALTIME`; Public Preview, enabled by a workspace admin under **Previews → Lakehouse RT**)
  - a **Serverless SQL** warehouse (type `PRO` with serverless compute)
- **Permissions** for the user behind the CLI profile:
  - **Can use** on both warehouses (to run queries)
  - **Can monitor** may also be needed to read the warehouses' scaling events and query history. If the cards show "Scaling data unavailable" or the cache check reports a query-history error, grant it.
  - `USE CATALOG`, `USE SCHEMA` and `SELECT` on the tables your queries read

## Quick start

```bash
npm install
npm run dev            # starts backend (3001) and UI (5173)
```

Then open http://localhost:5173:

1. Open **Setup**, choose your CLI profile (the workspace URL fills in), click **Load warehouses & catalogs**, pick the RT and Serverless warehouses and the default catalog and schema, then click **Save & test connection**.
2. Open **Queries**, edit or add queries that read your tables, use **Preview** and **Test** to check them, then click **Save queries**.
3. Open **Load Test**, choose a target, set the concurrency, and click **Start load test**.

For a single-process production build:

```bash
npm run build          # builds client/dist
npm start              # backend serves the built UI at http://127.0.0.1:3001
```

## Views

The sidebar switches between **Load Test** (the landing page), **Setup**, and **Queries**.

### Load Test

The main screen for running and watching a test.

#### Warehouse cards

There's one card per warehouse, refreshed every 5 seconds. The card for the warehouse(s) currently receiving queries is outlined.

| | Lakehouse//RT card | Serverless SQL card |
|---|---|---|
| **Status** | Running / Starting / Stopping / Stopped / Unreachable, with icon and label | same |
| **Size now** | **Now 12 DBU/h** from the latest scaling event, tagged **At base size** or **Autoscaled** | **3 × Medium · 1–6 clusters**, live from the warehouse stats API, tagged **At minimum** or **Autoscaled +N** |
| **Capacity** | Query size (with its base DBU/h) and the autoscaling cap (`max_dbu`), e.g. `Query size Small (base 12 DBU/h) · autoscales up to 252 DBU/h` | **Est. 72 DBU/h**: running clusters × the serverless list rate per cluster, plus the min–max range |
| **Activity** | When it last scaled | Running and queued queries, and when it last scaled |

These come from the same source as the **Monitoring** tab in the Databricks UI ("Current size (DBU/h)" for RT, the cluster chart for SQL warehouses). DBU/h figures are list rates. Lakehouse//RT's promotional DBU reduction (30% through January 31, 2027) applies at billing, so billed usage is lower than the RT figure shown.

Serverless DBU/h per cluster: 2X-Small 4 · X-Small 6 · Small 12 · Medium 24 · Large 40 · X-Large 80 · 2X-Large 144 · 3X-Large 272 · 4X-Large 528.

#### Target selector

**Submit queries to:**

- **Lakehouse//RT**: every worker queries the RT warehouse.
- **Serverless SQL**: every worker queries the serverless warehouse.
- **Both (50/50)**: half the concurrent workers query each warehouse (RT gets the extra one when the number is odd). Splitting workers rather than alternating queries gives each warehouse the same concurrency, so their QPS can differ. The split is shown next to the concurrency box, e.g. `Lakehouse//RT 13 · Serverless SQL 12`.

You can switch targets mid-run.

#### Concurrency

- The slider and the number box both set the number of concurrent queries, from **1** to **500**, and stay in sync.
- Typing a valid value applies it immediately. Values outside 1–500 are clamped when the box loses focus or you press Enter.
- Changes apply to a running test straight away. Workers are added, or they finish their current query and exit.
- **Start load test** / **Stop** controls the run, and the status shows in-flight queries and active workers.

#### Result-cache check

During and shortly after a run, a line such as **✓ Result cache bypassed · Lakehouse//RT: 0 hits / 53 checked · Serverless SQL: 0 hits / 13 checked** confirms from query history that no statement was served from the result cache. See [Result cache](#result-cache).

#### Charts

- **Queries per second (QPS)** and **Average latency per query (ms)**, per second, over the last 2 minutes.
- Both warehouses are plotted at once (RT in blue, Serverless in orange), so switching targets mid-run gives a direct comparison.
- Hover for a crosshair tooltip. The latest value is labeled at the right edge.
- Below each chart: completed and error counts, and p50/p95 latency (over the last 500 queries per warehouse).

#### Sample queries table

- Recent queries with finish time, warehouse, query name, rendered SQL (hover for the full text), latency, row count, and status (or the error).
- While running, it shows the latest 25. In **Both** mode it shows an even mix from each warehouse.
- **When stopped**, it shows everything retained (up to 25 per warehouse) and you can:
  - **sort** by clicking Finished, Warehouse, Query, Latency, Rows or Status (click again to reverse)
  - **filter** with the search box (query name, SQL or error text) and the warehouse, query and status dropdowns
  - **Reset** to the default newest-first, unfiltered view

### Setup

| Field | Notes |
|---|---|
| **CLI profile** | Profiles from `~/.databrickscfg`. Choosing one fills in its workspace URL. Choose "(none)" to authenticate by host instead. |
| **Workspace URL** | `https://…`; `https://` is added if you leave it off. |
| **Lakehouse//RT warehouse** | Pick from the list (shows name, type, size, state) or type the warehouse ID. |
| **Serverless SQL warehouse** | Same as above. |
| **Catalog / Schema** | The default namespace for every query. Unqualified table names resolve here, and fully qualified `catalog.schema.table` names also work. |

- **Load warehouses & catalogs** fills the dropdowns using the selected profile or URL, even before you save.
- **Save** writes `server/data/config.json`.
- **Save & test connection** runs `SELECT current_catalog(), current_schema(), current_user()` on both warehouses and shows the round-trip time.

### Queries

Define the workload. During a test, each submission picks one **enabled** query at random and fills in fresh parameter values.

At the top, the Setup catalog and schema are shown read-only, with a **Change in Setup** link.

Each query card has:

- **Name**, **Enabled**, **Delete**
- **SQL** using `{{param_name}}` placeholders. A placeholder can appear more than once and gets the same value each time within one rendering.
- **Parameters** (collapsible). When collapsed, it summarizes each parameter, e.g. `ship_class: single list`.
- **+ Add parameter**, **Preview** (three sample renderings), **Test** (one rendering run on both warehouses at once). Preview and Test results are collapsible too.

Warnings appear as you type:

- placeholders with no parameter, with an **Add it** shortcut
- parameters the SQL doesn't use

**Save queries** saves all queries together and rejects the save with a specific message if anything is invalid. A running test picks up saved changes immediately.

#### Parameter types

| Type | Settings | Renders as | Example output |
|---|---|---|---|
| **Range (min / max)** | Min, Max, Whole numbers or Decimals | a number | `42` · `3.141593` |
| **Single selection list** | List values (one per line), Text or Number | one value | `'Oasis'` · `7` |
| **Multi-selection list** | List values, Text or Number, Min picks, Max picks | a comma-separated list for `IN (...)` | `'Oasis', 'Icon'` · `1, 5, 8` |
| **Date range** | Start date, End date, optional **Must be after** | a `DATE` literal | `DATE'2026-03-14'` |

- **Text** values are quoted and escaped (`O'Hare` → `'O\'Hare'`). **Number** values must be numeric, so a value like `1; DROP TABLE x` is rejected.
- **Must be after** links a date to another date-range parameter in the same query. Its value is then always strictly later than that parameter's.
  - Chains (`start < mid < end`) and branches (two dates after the same start) work.
  - Overlapping ranges are fine: the earlier date is held back just enough that a later date always fits.
  - Impossible combinations, cycles, references to missing or non-date parameters, and invalid dates (e.g. Feb 30) are rejected on save.
  - Renaming or removing a date parameter updates or clears any link to it.

#### Query rules

- Queries must be read queries starting with `SELECT`, `WITH`, `VALUES`, `TABLE` or `FROM` (comments before them are fine), because each one is wrapped to bypass the result cache.
- A trailing `;` is fine.

## Example queries

These use a `bookings` table in the Setup schema with columns such as `ship_name`, `ship_class`, `purchase_amount`, `sailing_date` and `sailing_days`. Adjust names to your data.

**Point lookup with a single-selection list**

```sql
SELECT ship_class, SUM(purchase_amount) AS total_purchase_amount
FROM bookings
WHERE ship_class = {{ship_class}}
GROUP BY ship_class
```

| Parameter | Type | Settings |
|---|---|---|
| `ship_class` | Single selection list | Text · `Quantum`, `Vision`, `Oasis`, `Radiance`, `Voyager`, `Icon`, `Freedom` |

**`IN` list with a multi-selection list**

```sql
SELECT ship_name, ship_class, SUM(purchase_amount) AS total_purchase_amount
FROM bookings
WHERE ship_name IN ({{ships}})
GROUP BY ship_name, ship_class
```

| Parameter | Type | Settings |
|---|---|---|
| `ships` | Multi-selection list | Text · one ship name per line · Min picks 1 · Max picks 3 |

Renders as, for example, `WHERE ship_name IN ('Voyager of the Seas', 'Icon of the Seas')`.

**Ordered date window plus a numeric threshold**

```sql
SELECT count(*) AS sailings
FROM bookings
WHERE sailing_days >= {{min_days}}
  AND sailing_date BETWEEN {{start_date}} AND {{end_date}}
```

| Parameter | Type | Settings |
|---|---|---|
| `min_days` | Range | 3 – 14 · Whole numbers |
| `start_date` | Date range | 2025-01-01 – 2026-12-31 |
| `end_date` | Date range | 2025-01-01 – 2027-06-30 · **Must be after** `start_date` |

Renders as, for example, `… WHERE sailing_days >= 7 AND sailing_date BETWEEN DATE'2025-07-06' AND DATE'2027-02-12'`, with `end_date` always after `start_date`.

**Self-contained starter query (no tables needed)**

```sql
SELECT id AS sku, id % 500 AS store_id, (id * 7) % 1000 AS on_hand
FROM range(1000000)
WHERE id = {{sku}}
```

with `sku` as a whole-number Range from 0 to 999999. The four default queries look like this, so a fresh install can run before any tables exist.

## How measurements work

### Query execution

- Every query goes through the [SQL Statement Execution API](https://docs.databricks.com/api/workspace/statementexecution/executestatement) (`POST /api/2.0/sql/statements`). Both warehouses use the same code path; only the warehouse ID differs.
- Requests use `wait_timeout: 30s`, `INLINE` results and `JSON_ARRAY` format, with the Setup catalog and schema as the default namespace.
- Statements still running after 30 s are polled every 250 ms.
- **Latency** is measured in the backend from just before the request is sent until the result is parsed. It includes the HTTPS round trip and REST/JSON overhead as well as warehouse execution time. The overhead is the same for both warehouses, but it's a larger share of very fast RT queries.
- Each warehouse's charts and totals count only successful queries. Failures are counted as errors, and a worker waits 500 ms after an error before continuing.

### Result cache

Databricks SQL can return cached results without running a query, which would make a load test meaningless.

- The Statement Execution API has no session settings, so `SET use_cached_result = false` isn't available.
- In testing, the serverless cache key ignored comments and optimized away constant tricks (e.g. `WHERE 'nonce' IS NOT NULL`), so those don't help.
- Instead, every load-test and Test statement is sent as:

  ```sql
  SELECT * FROM (
  <your query>
  ) WHERE rand() >= 0
  ```

  The filter is always true, so rows are unchanged. Because it's non-deterministic, results are never cached.
- The **Result cache** line verifies this from query history (`result_from_cache`). At very high QPS it checks a sample rather than every statement.
- Because each query runs inside a subquery, the order of returned rows isn't strictly guaranteed. Timing isn't affected.
- The warehouses' SSD data cache can't be disabled on serverless and applies to both equally.

### Randomness

Each submission picks a random enabled query and generates fresh parameter values. Combined with the cache bypass, repeated SQL text still runs fresh every time.

### Warehouse scaling

| Value | Source |
|---|---|
| RT current DBU/h | `GET /api/2.0/sql/history/warehouse-events/{id}`, the latest `current_dbu`. This is the endpoint behind the Monitoring tab and isn't part of the documented public API. |
| Serverless active clusters, running and queued queries | `GET /api/2.0/sql/warehouses/{id}/stats` |
| Last scaling event (both) | warehouse events, as above |
| Size, min/max clusters, `max_dbu`, state | `GET /api/2.0/sql/warehouses/{id}` |

## Configuration reference

### Environment variables (server)

| Variable | Default | Purpose |
|---|---|---|
| `DATABRICKS_CLI` | first runnable `databricks` on `PATH` | Path to the Databricks CLI. Unrunnable binaries on `PATH` (e.g. built for another OS) are skipped automatically. |
| `DATABRICKS_TOKEN` | unset | Use this personal access token instead of CLI OAuth. |
| `PORT` | `3001` | Backend port. The Vite dev proxy expects 3001, so change `client/vite.config.ts` too if you change it in dev. |

### Saved files (`server/data/`, gitignored)

- `config.json`: Setup values

  ```json
  {
    "profile": "DEFAULT",
    "host": "https://<workspace>.cloud.databricks.com",
    "rtWarehouseId": "<id>",
    "serverlessWarehouseId": "<id>",
    "catalog": "main",
    "schema": "smartstock"
  }
  ```

- `queries.json`: the query list. It's created the first time you save on the Queries page; until then the built-in starter queries are used.

  ```json
  [
    {
      "id": "…",
      "name": "Sailings in a date window",
      "enabled": true,
      "sql": "SELECT count(*) FROM bookings WHERE sailing_date BETWEEN {{start_date}} AND {{end_date}}",
      "params": [
        { "name": "start_date", "type": "daterange", "min": "2025-01-01", "max": "2026-12-31" },
        { "name": "end_date", "type": "daterange", "min": "2025-01-01", "max": "2027-06-30", "after": "start_date" }
      ]
    }
  ]
  ```

  Other parameter shapes:

  ```json
  { "name": "sku", "type": "range", "min": 0, "max": 999999, "integer": true }
  { "name": "region", "type": "select", "valueType": "string", "values": ["North", "South"] }
  { "name": "stores", "type": "multiselect", "valueType": "number", "values": ["1", "2", "3"], "minCount": 1, "maxCount": 2 }
  ```

## Backend API

All routes are under `/api` on the backend.

| Method | Route | Purpose |
|---|---|---|
| GET / PUT | `/config` | Read or save Setup |
| GET | `/profiles` | CLI profiles (name, host) |
| GET | `/warehouses` | Warehouses in the workspace (accepts `profile` / `host` query params for unsaved values) |
| GET | `/catalogs`, `/schemas?catalog=` | Unity Catalog browsing |
| POST | `/test-connection` | Probe both warehouses |
| GET | `/warehouse-status` | State, size and scaling for both configured warehouses |
| GET / PUT | `/queries` | Read or save the query list (validated) |
| POST | `/queries/preview` | Three renderings of one query |
| POST | `/queries/test` | Run one rendering on both warehouses |
| GET | `/loadtest` | Run state, series, totals, samples, cache check |
| POST | `/loadtest/start`, `/loadtest/stop` | Start or stop a run |
| PUT | `/loadtest/settings` | `{ "target": "rt" \| "serverless" \| "both", "concurrency": 1–500 }` |

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `Could not get a token from the Databricks CLI … Run: databricks auth login …` | The CLI ran but has no valid login for that profile or host. Run the suggested `databricks auth login`. |
| `Cannot run Databricks CLI at "…" (ENOEXEC)` or `No runnable Databricks CLI found on PATH` | The CLI binary can't launch (wrong OS/arch) or isn't installed. Install it or set `DATABRICKS_CLI`. |
| Warehouse card shows **Stopped** | Start it in the Databricks UI. The first queries after a start are slow while it spins up. |
| **Scaling data unavailable** | The profile lacks permission to read warehouse events or stats, or the internal events endpoint changed. |
| Result cache line shows **hits** | A statement was served from cache. Check that the query is a plain read query and that nothing else is running the same SQL on the warehouse. |
| Save rejected on Queries | The message names the query and parameter, e.g. min > max, more picks than values, or an impossible date ordering. |
| Many errors at high concurrency | Look at the queued count and Autoscaled tags on the cards (warehouse-side), or reduce concurrency if the local machine is saturated (client-side). |

## Limitations

- **One client process:** all concurrency comes from one Node process on your machine, so very high settings can be limited by local CPU or network rather than the warehouses.
- **REST overhead in latency:** latency includes REST overhead (see [Query execution](#query-execution)), which matters most for sub-100 ms RT queries.
- **Undocumented RT scaling data:** RT's current DBU/h comes from the endpoint behind the Monitoring tab, which isn't part of the documented public API and could change. Lakehouse//RT itself is in Public Preview, so its behavior may change too.
- **Metrics are kept in memory:** the last 2 minutes of series, 500 latencies and 25 samples per warehouse. Restarting the backend clears them.
