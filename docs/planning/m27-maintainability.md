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
