# M9 rehearsal and comparison

The M6 release used a performance waiver after two API controls on the same build reported 16 and 12 unstable measurements. The old reports stay readable through the original comparison mode. Use the M9 protocol for new release evidence. [M6 runbook](m6-performance.md)

## Rehearsal conditions

Build the exact source revision with the maintained Dockerfile. Use a separate Compose project, disposable PostgreSQL storage, Mock worker and benchmark drivers. Verify the Compose labels, mounts, database name and service health before running any workload. The API driver joins the scratch web service's network namespace. The browser driver connects through verified scratch HTTPS. Keep the drivers on independent CPU allocations and run them sequentially. Record the actual image digests, runtimes, limits and affinity in the private evidence.

Set `MOMENTUM_PERF_PROTOCOL=9`, `MOMENTUM_BENCHMARK_REHEARSAL=1`, `MOMENTUM_PERF_ENVIRONMENT` and `MOMENTUM_PERF_FIXTURE_SHA256` for both drivers. Use the following fields in the environment JSON.

| Field | Value |
| --- | --- |
| `runner` | `unraid` for acceptance, `workstation` for diagnosis |
| `topology` | `container-https`, `ssh-https` or `local-https` |
| `postgresVersion`, `webNodeVersion` | Versions from the running scratch services |
| `allocationFingerprint` | SHA-256 of the recorded scheduling and resource settings |
| `webCpus`, `dbCpus`, `workerCpus`, `driverCpus` | Positive CPU allocations |
| `webMemoryMiB`, `dbMemoryMiB` | Positive memory limits |

The fixture fingerprint identifies the exact synthetic workload and seed code. Print it with `node --input-type=module -e "import {m9FixtureFingerprint} from './scripts/perf/protocol.mjs'; console.log(m9FixtureFingerprint())"`. Both drivers verify that fingerprint against the benchmark file they load. The API driver verifies the seeded row count. Keep allocation and fixture inputs identical between reports. Keep host addresses, service credentials, query text and environment files out of release evidence.

Run the API command inside the scratch driver with its database connection set. The GET page measurements in this command are HTTP timings. Chromium runs separately.

```sh
node scripts/perf/benchmark.mjs --base-url "$SCRATCH_WEB" \
  --use-rehearsal-db --sizes 1000,10000,50000 --commit "$SOURCE_SHA" --output "$API_REPORT"
```

Prepare the same 10k fixture with eight ready quests before every browser report. Run the seed command from the API driver, then run the browser command from the separate browser driver. The browser driver needs the scratch CA in `NODE_EXTRA_CA_CERTS`.

```sh
node scripts/perf/benchmark.mjs --base-url "$SCRATCH_WEB" \
  --use-rehearsal-db --seed-only --sizes 10000 --commit "$SOURCE_SHA"
node scripts/perf/browser.mjs "$SCRATCH_HTTPS" "$SOURCE_SHA" "$BROWSER_REPORT"
```

## Acceptance

Use independent same-revision reports for the reciprocal 15% control. Keep failures in the evidence. Compare candidates only after the control passes. Use five baseline and candidate pairs in alternating order, the same fixture sizes, and 30 samples per browser route, profile and cache state. A fresh browser context measures the cold view against a warmed server. The following navigation in that context measures the warm view.

Use a separate comparison for API reports and browser reports.

```sh
node scripts/perf/compare.mjs --strict --control "$CONTROL_A" "$CONTROL_B"
node scripts/perf/compare.mjs --strict --repeat 5 "$BASELINE_DIR" "$CANDIDATE_DIR"
```

Apply the existing budgets to median run-level percentiles. The assignment workload remains separate from the idle worker pickup budget. Backlog, database and server timing help identify a bottleneck. Retain these measurements with the release evidence.

If Unraid is still unstable, use a disposable workstation to test the variance hypotheses. An Unraid control and comparison are required before changing the production revision.
