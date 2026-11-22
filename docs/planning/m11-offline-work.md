# M11 — Read-only offline projects and quests

## Outcome

On Android and desktop, the owner can deliberately keep selected project and
quest views available for reading without turning offline storage into a second
workspace. Capture remains the only offline write path. The current decision
keeps workspace and API responses network-only, so this milestone adds an
explicit selected snapshot boundary. [Offline ADR](../adr/0009-offline-capture-and-source-previews.md) · [Project persistence](../../lib/db/workspace.ts) · [Quest views](../../components/workspace-quests.tsx)

## Work packages

1. **M11-01, first PR, snapshot contract.** Baseline the installed capture shell on Android
   and desktop, including an update with a queued item. Define a versioned IndexedDB store
   for selected read models. A snapshot may contain one project overview,
   milestones, checkpoint, quest summaries, and one selected quest detail.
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
snapshot body in logs or telemetry. The exit requires the same scenarios on
Android and desktop, with the capture outbox intact after an app update.

## Dependencies

M11-01 starts with shipped project and quest fields. M12 can extend the snapshot
format later. Reuse M10 outbox fixtures as they become available. M11-02 and
M11-03 build on the pinned reader. Hand the verified offline states to M15 and M16.
