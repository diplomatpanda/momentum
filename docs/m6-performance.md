# M6-01 performance benchmark

`scripts/perf/benchmark.mjs` measures the Momentum shell and its persistence
boundaries using generated data. It records percentile timings and status
counts only; generated capture text, URLs, IDs, credentials, and response
bodies are never written to the report.

## Local disposable run

Use a PostgreSQL admin connection that can create databases. The guard accepts
only loopback hosts and rejects the usual production database names.

```powershell
$env:TEST_DATABASE_URL = 'postgres://postgres@127.0.0.1:5432/postgres'
npm run build
npm run worker:build
node scripts/perf/benchmark.mjs --sizes 1000,10000,50000 --output output/performance/m6-baseline.json
```

The benchmark creates `momentum_bench_*`, applies all migrations, seeds each
dataset size, measures the API and direct database queries, drains eight mock
worker assignments per tier, writes an aggregate report, and drops the disposable
database even if a run fails. `worker:build` is required for worker throughput;
without `worker-dist/worker/engine.js` that section is marked skipped.

For a quick check, use `--sizes 1000` with `npm run perf:benchmark`.

## Isolated Unraid rehearsal

Run the scratch Compose stack first. Use its web image to provide Node and
the database client. For release comparisons, run the driver in a separate
container with the scratch web service's network namespace and independent
CPU resources. Use the scratch database service named `database` and the
`momentum_perf` database:

```bash
MOMENTUM_BENCHMARK_REHEARSAL=1 \
  TEST_DATABASE_URL=postgres://postgres@database:5432/momentum_perf \
  node scripts/perf/benchmark.mjs \
  --base-url http://127.0.0.1:3000 \
  --use-rehearsal-db --skip-browser \
  --sizes 1000,10000,50000 \
  --output output/performance/m6-unraid-rehearsal.json
```

`--use-rehearsal-db` is guarded by `MOMENTUM_BENCHMARK_REHEARSAL=1`, accepts
only the `database` service and `momentum_perf` database, and deletes only
rows carrying the deterministic `M6BENCH` prefix. It never creates or drops
the database. The existing scratch Mock worker drains assignment fixtures;
the report records its observed queue wait. Use `--skip-browser` for the
API timing and run the browser timing separately from a desktop or phone hop.
API requests consume the complete response before the next sample. The
timings include response transfer, and the driver can reuse its connections.

For API-only measurements, forward the scratch web port over SSH:

```bash
ssh -N -L 3147:127.0.0.1:<scratch-port> <unraid-host>
MOMENTUM_BENCHMARK_REHEARSAL=1 \
  node scripts/perf/benchmark.mjs \
  --base-url http://127.0.0.1:3147 \
  --skip-seed --sizes 1000 \
  --output output/performance/m6-unraid-rehearsal.json
```

`--skip-seed` is intentionally API-only: it does not receive a database URL,
does not run migrations, and does not alter the scratch database directly.
It measures health, readiness, representative pages, search, and capture
against the already isolated fixture. To keep a PC hop completely read-only,
use `--browser-only`; it measures health, readiness, pages, and search without
capture, assignment, or worker work:

```bash
node scripts/perf/benchmark.mjs --base-url http://127.0.0.1:3157 \
  --browser-only --sizes 1000 --commit <40-character-sha>
```

Run the full local disposable mode for assignment and worker throughput.
Remote targets require the explicit
`--allow-private` flag plus `MOMENTUM_BENCHMARK_REHEARSAL=1`; this prevents an
accidental production mutation from a copy-pasted command.

## Initial budgets

These are review targets, not claims about an unmeasured deployment:

| Surface | Target |
| --- | ---: |
| Health/readiness p95 | < 150 ms |
| Capture p95 / p99 | < 250 / 500 ms |
| Search p95 at 10k / 50k | < 300 / 600 ms |
| Assignment p95 (excluding inference) | < 500 ms |
| Worker queue wait p95 | < 2 s |

Idle pickup is measured from the first job in each batch. Backlogged jobs are
reported separately. The benchmark uses the local simulation adapter.

## Browser and comparison

From the workstation, use the trusted rehearsal CA with
`node scripts/perf/browser.mjs <loopback-https-url> <source-commit> <report>`.
It measures time to first byte and first contentful paint for the same three
pages at desktop and phone viewports in fresh and reused browser contexts.
The default is 30 samples for each route and cache state. Set
`MOMENTUM_BROWSER_SAMPLES` only for a bounded diagnostic run.

Compare two reports with
`node scripts/perf/compare.mjs <baseline-report> <candidate-report>`.
The comparison checks the latency budgets and 15% p95 regression threshold.
Record the image commit, browser version, host CPU allocation, and PostgreSQL
version for each accepted reference. Run comparable samples when the
rehearsal is otherwise idle. It checks each run-level median p95 against the
15% regression limit. Capture p99 must remain at or below 500 ms. Other p99
values are retained as diagnostic report fields.

For a release comparison, place five baseline reports in `baseline/1.json`
through `baseline/5.json` and five candidate reports in `candidate/1.json`
through `candidate/5.json`. Keep the same seeded fixture and alternate the
order of each pair. Then run:

```powershell
node scripts/perf/compare.mjs --repeat 5 baseline candidate
```

The command compares the median of the five run-level p95 values and applies
the capture p99 budget. It fails on any request error, incomplete worker drain,
absolute budget breach, or 15% p95 regression. The report records the
aggregation count and statistic.

Run a same-revision control first with
`node scripts/perf/compare.mjs --control <first-report> <second-report>`
for both API and browser reports. It checks the relative threshold in both
directions. Hold the release if the identical revision exceeds that limit.
