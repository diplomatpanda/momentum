# M9 — Performance follow-through

**Complete at the owner's direction.** M9 delivered the benchmark protocol,
isolated Unraid controls and a 50k search profile. API and browser repeatability
exceeded the 15% limit. M9-03's optimization and candidate comparison remain
deferred. The owner approved merging the tooling and closing the milestone on
that evidence. [M9 evidence](../m9-performance.md)

## Outcome

Momentum can improve measured bottlenecks without turning noisy measurements
into release claims. M6 already shipped the benchmark, browser driver,
comparison budgets, and same-revision control procedure. See the
[M6 performance baseline](../../docs/m6-performance.md),
[benchmark driver](../../scripts/perf/benchmark.mjs), and
[comparison tool](../../scripts/perf/compare.mjs).

## Shipped baseline

The current controls use the same fixture and revision, compare reciprocal
same-revision runs, and fail when p95 moves beyond 15 percent. The budgets stay
unchanged at 150 ms for health and readiness, 250 ms p95 and 500 ms p99 for
capture, 300 ms and 600 ms p95 for 10k and 50k search, 500 ms for assignment,
and 2 seconds for idle worker pickup. M6 reports API and browser metadata with
redacted identifiers. M6 shipped with a release-specific waiver after successive
same-revision API controls exceeded the variation threshold. A passing final
candidate comparison remains unverified.

## Work packages

1. **M9-01, first PR, same-revision control.** Capture two same-build API reports
   and two same-build browser reports on an idle disposable LAN rehearsal.
   Run the existing reciprocal control comparison on each pair. Record the
   fixture fingerprint, runtime, host allocation, sample counts and unstable
   labels in a sanitized report. Keep cold and warm Hideout, Library and Quests
   measurements separate at phone and desktop widths. Publish failed controls
   alongside the procedure so another operator can reproduce the diagnosis.
2. **M9-02, variance isolation.** Re-run the same fixture with fixed CPU and
   database resources, alternating baseline and candidate order. Separate
   browser cache, database load, worker pickup, and hosted inference latency
   from application regression. Depend on M9-01 and retain the M6 commands.
3. **M9-03, measured optimization.** Rank no more than three candidates from
   accepted reports and existing server timing fields. Each candidate names
   the affected route or query, expected budget, rollback, and before report.
   Implement one candidate per reviewable change set and repeat the control.

## Interfaces and acceptance

Reports remain JSON artifacts with stable metric labels and no content, URLs,
credentials, or private hostnames. A synthetic same-revision pair that fails
the reciprocal 15 percent check is reported as unstable. Repeat controls after
isolating variance. Use five alternating baseline/candidate pairs only after
controls pass. Apply every M6 budget and the 15 percent p95 comparison to the median
report with matching fixture and revision metadata. A future performance
release still requires a measured improvement that passes these budgets and
the comparison procedure, with the control evidence attached.

## Dependencies

M9-01 depends on M6-01 and M6-02 evidence. M9-02 depends on M9-01. M9-03
depends on an accepted M9-02 report. M15 and M16 may consume the same privacy
safe measurement conventions.
