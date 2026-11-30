# M11 — Read-only offline projects and quests

The [offline workspace decision](../adr/0046-offline-workspace-and-images.md) supersedes the original pin-only scope below. Existing pinned copies remain part of the upgrade path.

## Outcome

On Android and desktop, the owner can deliberately keep selected project and
quest views available for reading without turning offline storage into a second
workspace. Capture remains the only offline write path. The current decision
keeps workspace and API responses network-only, so this milestone adds an
explicit selected snapshot boundary. [Offline ADR](../adr/0009-offline-capture-and-source-previews.md) · [Project persistence](../../lib/db/workspace.ts) · [Quest views](../../components/workspace-quests.tsx)

## Work packages

1. **M11-01, first PR, snapshot contract.** Baseline the installed capture shell on Android
   and desktop, including an update with a queued item. Define a versioned IndexedDB store
   for selected read models. Pin a project overview with its milestones,
   checkpoint, and quest summaries, or pin one quest's details separately.
   Store entity IDs, entity versions, captured time, last validated time, and a
   bounded payload. Add explicit Pin, Refresh, and Remove actions. Pin and
   Refresh require an online response. Remove deletes the local snapshot and
   never archives or changes the server record. Provide a precached, stateless
   offline reader reachable from the installed start screen. It reads only pinned
   local copies. Surface quota failure or device eviction with a truthful empty state.
2. **M11-02, privacy and update durability.** Keep snapshots out of Cache
   Storage and service-worker navigation caches. Show the last validated time,
   stale state, and a clear local-data action. Add an IndexedDB migration for
   app updates that preserves `momentum-capture-outbox` records and either
   migrates or safely removes incompatible snapshots. Do not cache runs,
   credentials, provider metadata, or unselected Library bodies.
3. **M11-03, real-device proof.** Exercise Android Chrome installed as a PWA
   and desktop Chromium. Pin a synthetic project and quest online, enable
   airplane mode, close and restart the browser, read both records, then
   reconnect and verify Refresh and Remove. Repeat across a service-worker
   update with a queued capture present.

## Interfaces and acceptance

The snapshot read model is derived from the existing project, milestone,
checkpoint, quest, and versioned workspace records. Offline screens are
read-only and label stale data. A pinned record opens offline after a browser
restart. An unpinned record does not appear from local storage. Refresh updates
only the selected record when online. Remove makes it unavailable offline.
Synthetic privacy checks find no workspace response in Cache Storage and no
snapshot body in logs or telemetry. Device checks cover the capture outbox
and pinned copies after an app update.

## Device rehearsal

Use a dedicated private HTTPS origin with disposable PostgreSQL and a separate
local CA. Verify the public CA fingerprint before trusting it. Keep the origin
and browser profile stable throughout the device check.

1. Install the M10 baseline in Android Chrome and desktop Chromium. Turn off
   network access, save a synthetic capture, and reopen the installed app.
   Confirm the draft is still queued.
2. Serve the snapshot-capable rehearsal worker with capture POSTs held at
   `503`. Reconnect, pin the sample project and quest, and leave the third
   sample unpinned. Disconnect, reopen the installed app, and read both pins
   from **Capture → Offline work**. Confirm last-checked and stale indicators.
3. Serve the exact candidate worker and confirm that it takes control. Repeat
   the offline reopen. Confirm both pins and the original capture still
   appear on the same profile. Release the capture hold and verify one
   canonical Library record.
4. Update the sample project online. Refresh its copy and verify the new
   project data and unchanged quest copy. Remove the project copy, reopen
   offline, and verify the quest remains. Confirm the online project still
   exists.

Record the device, browser version, worker revisions, and results when running
the physical-device check.

## Release and closeout

M11 is complete. Momentum PR #37 deployed to the private Unraid stack at
`d7dbda73da6cc5fd76d04012d35f8e8c8ac15a4f`. The released source tree matched the
rehearsal commit `81609555b39941f9b2c1b8895b8081bb2fef4689`.

- Standalone verification passed. Linux integration passed 281 browser checks,
  including 18 M11 checks, 13 worker checks, and three storage checks. The main
  browser pass had 28 expected skips.
- Installed desktop Chromium preserved both pins and a queued capture across
  the worker update and a browser restart. Refresh and local removal preserved
  the server project. The queued capture produced one Library item.
- The owner waived the physical Android installation and update check for
  closeout. Phone-sized Chromium checks passed. Physical Android behavior remains
  unverified and can be checked using the device rehearsal procedure above.
- The Unraid backup restore drill and 36 catalog and deployment checks passed.
  The release marker and current source link match the deployed commit. All
  seven runtime containers are healthy. The browser smoke test verified HTTPS
  readiness and offline Capture and Offline work at desktop and 393px widths.
  The previous release `9873c837f3881cbbeeda0492f70ed08e0c1bafd0` is the rollback
  reference.

## Dependencies

M11-01 starts with shipped project and quest fields. M12 can extend the snapshot
format later. Reuse M10 outbox fixtures as they become available. M11-02 and
M11-03 build on the pinned reader. Hand the verified offline states to M15 and M16.
