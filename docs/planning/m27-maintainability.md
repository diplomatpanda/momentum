# M27 — Code quality and agent maintainability

## Outcome

Make Momentum easier to change safely by reducing duplicated boundary logic,
clarifying ownership between Library, workspace and run review code, and giving
agents a repeatable way to find and verify the smallest relevant change.

M27 is a maintenance milestone. It does not add product capabilities, change
the database schema, replace M10's capture synchronization, or replace M21's
execution policy and lifecycle work.

## Work packages

1. **M27-01 — Update the maintainer and agent guides.** Replace the obsolete
   M0-only guidance with current task routing, identify the owning modules and
   checks, and mark the original kickoff documents as historical.
2. **M27-02 — Make verification repeatable.** Add a repository verification
   command that runs the existing formatting, lint, type and fixture checks.
   Reuse the disposable database setup and local-target guards. Add a separate
   integration mode for PostgreSQL and Chromium that reports missing
   prerequisites instead of silently passing.
3. **M27-03 — Consolidate mutation request handling.** Characterize and share
   JSON parsing and common HTTP error mapping across Library, project and quest
   mutations. Preserve endpoint-specific validation, conflict bodies, archive
   replay and cross-origin behavior.
4. **M27-04 — Clarify the Library and workspace database boundary.** Extract
   genuinely shared row mapping and project-event recording while retaining
   transaction locks, canonical source links and concurrent conversion behavior.
5. **M27-05 — Share run review reads.** Reuse event and artifact projections in
   quest-run and Library-enrichment detail while retaining owner, run-kind,
   approval and suggestion behavior.
6. **M27-06 — Verify, deploy and close out.** Have fresh agents trace a project
   edit and a run-review artifact using the guide, then run the full checks,
   rehearse the release, merge through Gitea and verify the exact commit on the
   private Unraid deployment.

## Boundaries and evidence

M10 retains capture outbox, reconnect, share-target and offline behavior.
M21 retains worker settlement, permission gates, queue recovery and execution
state transitions. M9-03 remains deferred until its repeatability controls
pass. M27 changes must preserve existing API responses, database records,
event names, artifact checksums and responsive UI behavior.

Use fixture or mock providers in automated tests. Live provider checks require
explicit opt-in. The release record must include the source revision, focused
test results, rehearsal evidence, deployed commit, readiness check and rollback
reference without storing credentials or personal content.

## Closeout

**Complete on November 22, 2026.** Momentum PRs #27–31 merged the maintenance
work. Operations PR #37 pinned `c78d9a7a45af5209d22dff0dcd4b89ea12d05bbb` from
Momentum `main`. Its tracked tree matched the fixture-only Unraid rehearsal.

- `npm run verify` passed on Windows and Linux. The Linux fixture run recorded
  72 passing tests and two environment-dependent skips.
- `npm run verify:integration` passed in isolated Linux with PostgreSQL 17
  and Chromium. Three storage checks, 13 worker checks, 219 desktop and phone
  checks, the queue test, and 12 mock-worker browser checks passed. The first
  browser pass includes 27 expected skips for opt-in, separate-pass, or
  desktop-only cases. The standalone release rehearsal passed 30 focused
  Playwright checks with two desktop-only skips.
- Fresh Sol and Luna agents used the maintainer guide to trace stale project
  edits and the saved run artifact. The stale-edit browser check and both
  run-detail contract checks passed on separate disposable databases.
- All 38 targeted operations checks passed. The PostgreSQL backup restored
  successfully to a disposable database. The prior healthy release,
  `f44c9e71a7a0936ded05ce25814a370e85f792b8`, is the rollback reference.
- Unraid recorded the deployed commit in its release marker and source link.
  All seven runtime containers were healthy, and PostgreSQL reported 14
  applied migrations. Private HTTPS readiness and read-only browsing passed
  at 1366 × 900 and 393 × 844. Screenshots show the synthetic fixture gallery.

The initial Windows integration attempt hit PostgreSQL connection timeouts.
The first isolated Linux browser run reached test timeouts under its CPU limit.
The final Linux run had more CPU and used the same browser assertions.

The dependency audit still reports the existing Drizzle ORM advisory
GHSA-gpj5-g38j-94v9. M9-03 remains deferred. The next product package is M10-01,
which records the capture outbox contract before synchronization changes.
