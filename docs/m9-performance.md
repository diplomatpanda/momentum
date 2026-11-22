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

## November 22, 2026 control result

Both controls ran `d9024a97cc8540590566a05faaeeada3a91491d0` on isolated Unraid services with verified build sources, pinned CPU assignments, Node 22.23.5 and PostgreSQL 17.10. Each API report contains all three tiers, zero request errors and 60 completed Mock jobs with empty queues. Each browser report contains 360 measured navigation samples. The same-revision control failed in both report groups.

| Measure | Run A | Run B | Gate |
| --- | ---: | ---: | --- |
| 50k body search p95 | 731.60 ms | 740.74 ms | 600 ms |
| 50k body search server timing p95 | 721.15 ms | 725.60 ms | Diagnostic |
| 50k assignment p95 | 117.89 ms | 43.21 ms | 15% repeatability |
| 50k readiness p95 | 53.26 ms | 28.43 ms | 15% repeatability |
| Mobile Quests cold TTFB p95 | 69.41 ms | 37.85 ms | 15% repeatability |
| Mobile Library warm TTFB p95 | 675.78 ms | 881.18 ms | 15% repeatability |

The API control exceeded 15% reciprocal variation on 16 of 33 endpoint p95 measurements. The browser control exceeded it on 6 of 24 TTFB and first-contentful-paint measurements. The highest idle pickup p95 was 965.36 ms and the highest capture p99 was 83.50 ms across both runs.

PostgreSQL scanned all 50,000 matching synthetic rows before sorting the top 11 in the ranked body-search profile. Three Unraid executions took 609–636 ms. A session-local serial plan still scanned all rows and took 579–626 ms. Eight workstation SQL-only executions took 132–170 ms. The broad match and sort account for most of the measured body-search latency. The cause of variation in lower-latency endpoints remains unresolved.

**Milestone closed by owner decision.** The owner approved merging the benchmark tooling and evidence after reviewing the failed controls. The 15% repeatability limit and latency budgets still govern future performance releases. M9-03 is deferred. Use the body-search profile to guide the first optimization once both controls pass on Unraid. Production remains on the M6 revision.
