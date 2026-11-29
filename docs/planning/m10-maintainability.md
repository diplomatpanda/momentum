# M10 — Maintainable capture and workspace code

Quick Capture now saves Scratch. Typed captures queued by earlier releases
retain their original replay behavior. Scratch conversion clears the tag in the
same transaction as Task creation, Note conversion, or Review enrollment.
Scratch can also archive a capture using its current Library version. Restoring
the capture returns it to Scratch with its original tag and context.

The original M10 Quick Capture accepted Task, Note, Review, Project, and Quest. The action fixes
the type and payload before the request is sent. Reconnect tests verify that
each capture is saved once and that an acknowledgement leaves newer drafts intact.

## Outcome

The highest-risk maintenance work is chosen from repository evidence and
validated against real browser behavior. The first pass covers the capture
outbox because it crosses IndexedDB, the service worker, the idempotent Library
API, Android share drafts, and reconnect behavior. See the [capture outbox](../../lib/capture-outbox.ts), [service worker](../../public/service-worker.js),
and [offline decision](../adr/0009-offline-capture-and-source-previews.md).

## Shipped baseline

`capture-outbox.ts` stores pending and conflict records in IndexedDB, replays
the same request ID, removes a record only after an acknowledged response, and
defers network failures. The service worker caches only the capture shell and
immutable static assets. Workspace API responses remain network-only. These
boundaries are the maintenance contract. A generic client cache or a second
queue is out of scope.

## Work packages

1. **M10-01, first PR, capture outbox contract.** Add a browser fixture and
   focused tests for enqueue idempotence, payload conflict, ordering, in-flight
   sync coalescing, 2xx removal, 409 retention, retry, IndexedDB failure, and
   refresh during an offline submission. Document the request shape and the
   service-worker update invariant that existing outbox data survives.
2. **M10-02, isolate capture synchronization.** Move reconnect and replay coordination
   out of the standalone capture screen using the existing outbox operations.
   Preserve exact request IDs, save acknowledgements and conflicts. Stop once the
   same behavior passes across reload, reconnect and storage failure.
3. **M10-03, rank the next slice.** Compare project/quest editing with run review
   using defect history, duplicated validation and uncovered state transitions.
   Record evidence, user impact and a smallest safe change for each. Refactor the
   highest-impact demonstrated workflow problem with a regression test. Shared
   request parsing, database projections and run-review reads are coordinated
   with M27 and should not be duplicated here. If neither workflow has a
   demonstrated defect or maintenance cost, close with the evidence.

## Interfaces and acceptance

The outbox record remains keyed by `requestId` and contains only capture text,
optional context, creation time, status, and a user-facing error. Metrics and
reports exclude bodies, URLs, credentials, and provider prompts. A synthetic
offline capture survives reload, syncs once after reconnect, and remains for a
conflict. A second sync call shares one in-flight operation. Updating the app
does not delete queued records. The ranked table names its evidence and the
selected slice removes one measured risk without a new data-loss or keyboard
regression.

Capture writes are bounded before JSON parsing: the request is at most 128 KiB,
the exact capture text is at most 64 KiB UTF-8, and optional context is at most
16 KiB UTF-8. A confirmed permanent rejection is retained as a `rejected`
outbox record for editing; it is never replayed automatically. Editing creates
a new request ID, while transient failures retain the original request ID for
idempotent replay. Older records without the new status remain pending.

## M10-01 baseline contract and findings

The first contract suite is `tests/m10-capture-outbox.spec.ts`. It uses a
real Chromium IndexedDB, a loopback HTTP proxy, and the current service-worker
source plus a versioned source variant. The suite records these invariants:

- the outbox is keyed by `requestId`; enqueueing the same payload twice leaves
  one record, while a changed payload raises a conflict without overwriting the
  original;
- pending records replay in `createdAt` order, concurrent sync calls share one
  in-flight operation, and a `409` remains in IndexedDB until explicit retry;
- IndexedDB errors do not send or discard a pending record;
- the capture shell remains available after a true offline reload;
- an activated service-worker update preserves the outbox and keeps `/api/*`
  responses out of the shell cache. The shell cache is revisioned and the
  previous revision is removed only after activation.

| Baseline finding | User impact |
| --- | --- |
| Background replay treated any 2xx as confirmation. The foreground form checked for an item. | An ambiguous replay reply could delete the only durable browser copy. |
| Foreground saves deleted the queued copy on non-retryable 4xx replies. | Reloading after a rejected submission could lose the exact draft. |
| Background acknowledgement returned counts while the form kept the previous request ID. | The form could still offer a retry for a capture already saved. |
| Android share handoff generated a capture ID separate from the opaque share ID. | An offline reload of the share page could not find the handed-off draft. |

`POST /api/library` receives a UUID v4 request ID, exact text, and optional
context. It returns `201` for a new item and `200` for an exact replay of an
active item. A `409` identifies incompatible content or an archived item. The
capture shell and app data keep separate browser storage boundaries.

Quick Capture and the standalone page interpret the same submission and
reconnect results. Each applies acknowledgements only to the matching request
and uses a version-checked archive for Undo. Expiry of the success message
timer leaves the modal receipt available until the owner dismisses it or
archives its item.

## M10-03 workflow comparison

| Rank | Workflow | Evidence and selected action |
| --- | --- | --- |
| 1 | Run review | Completed runs stop polling. The versioned review command correctly returns a `409` when another tab resolves the same run. Reload the detail after that response and announce the conflict. The two-tab test checks one decision, an unchanged artifact, and focus recovery. |
| 2 | Project and quest editing | The versioned form already refreshes after a stale write and retains its draft. The existing two-tab project test covers this behavior. |

## Dependencies

M10-01 depends on M5-03 and the current capture outbox. M10-02 depends on the
M10-01 fixtures and may consume M9 reports. M10-03 depends on the approved
capture refactor. M11 consumes the outbox durability contract and M15 reviews its
interaction states.

## Closeout

**Complete on November 22, 2026.** Momentum PRs #33–35 delivered the capture
contract, synchronization and review recovery. Operations PR #38 pinned
`9873c837f3881cbbeeda0492f70ed08e0c1bafd0` from Momentum `main`.
The merged tree matched the isolated Unraid rehearsal.

- M10-01 passed all 16 characterization checks on the shipped M27 runtime,
  before the M10 application changes.
- `npm run verify` passed on Windows and Linux. `npm run verify:integration`
  passed in isolated Linux with PostgreSQL 17 and Chromium. The 250 enabled
  desktop and phone checks, queue admission check, 12 mock-worker browser
  checks, three storage checks, and 13 worker checks passed. The main
  browser pass had 28 expected skips.
- The standalone rehearsal passed 59 browser checks with one expected skip.
  It proved worker activation and cached offline capture, idempotent replay
  after a real interrupted write, Undo, retained rejected drafts, and recovery
  from a stale review decision. A fixture cleanup correction cleared the seeded
  quest and run. Independent checks confirmed the review and Crew cases can use
  the same test database in sequence.
- All 38 operations checks and the PostgreSQL backup restore drill passed.
  The previous healthy release, `c78d9a7a45af5209d22dff0dcd4b89ea12d05bbb`,
  is the rollback reference.
- The live release marker and source link matched the pinned commit. All seven
  runtime containers were healthy, HTTPS readiness passed, and PostgreSQL
  reported 14 applied migrations. The live capture shell remained interactive
  after a service-worker-controlled offline reload at 1366 × 900 and
  393 × 844. The Library, Runs, and Share routes also passed read-only checks.

Previously queued shares keep their original request IDs and can be recovered
through Capture on the same browser and origin. New shares can also resume on
their share page. Physical installed Android verification belongs to M11.
