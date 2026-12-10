# 0009 â€” Offline capture and source previews

## Decision

Use the existing idempotent Library capture API for synchronization. The
HTTPS capture app keeps its outbox in IndexedDB. Its service worker caches
the stateless Share and Offline work documents and their static assets.
The workspace and API stay network-only. An update precaches both documents
and their assets before taking control. Installed launches open Hideout while
retaining the existing manifest identity. The old launch URL redirects to
Hideout, and typed capture links open Quick Capture there. If the network is
unreachable, the service worker routes launches to Offline work, which can
open the same capture dialog without caching dashboard content.
Android shares enter as drafts and follow the same confirmation and outbox
path as typed captures.

All capture entry points use the same delivery path. A request leaves the
outbox only after a 200 or 201 response contains the Library row fields the
capture UI needs (including a positive version). Network failures, malformed
success responses, timeouts, rate limits, and server failures leave the
original request pending. A request conflict remains visible for manual
review; other client rejections remain visible as rejected records and are
not replayed automatically. Corrected records replace a rejected origin in
one IndexedDB transaction; Android share handoff URLs remain stable through
that replacement via the record's origin request ID.

Keep an unfinished ordinary capture on the device across browser restarts.
Quick Capture recovers the text, optional context, and editing position.
Closing the sheet keeps the draft, its selected type, and any selected project.
Save hands that version of the draft to the idempotent outbox.
An acknowledgement clears the submitted version while preserving subsequent
edits. The share target continues to use its own opaque draft identifier.

Use a separate versioned IndexedDB database to store read-only copies of work
the owner explicitly pins. Return a bounded field projection from the online
snapshot endpoint. A project copy contains the overview, checkpoint, milestones,
and quest summaries. A quest copy contains one questâ€™s details. The reader
loads only local copies and can retry captures through Quick Capture.
Pin and Refresh are explicit online reads. Remove and Clear pinned copies affect
only the snapshot store.

The automatic workspace sync described in [ADR 0046](0046-offline-workspace-and-images.md)
now handles new offline data through Settings → Sync. The task detail page no
longer creates manual pins. The legacy reader can still open, refresh, and remove
copies already on the device.

The managed Unraid release terminates HTTPS with its own persistent CA on
the private LAN. The HTTP listener continues to serve online use. The
worker, PostgreSQL, and provider gateway keep their existing network
boundaries.

An isolated fetch service handles previews of saved URLs. The service allows
exact approved HTTPS hosts by default; an explicit `MOMENTUM_PREVIEW_HOSTS=*`
setting permits any public HTTPS host. It validates all DNS results, pins the
socket to a validated public address, revalidates redirects, bounds time and
response size, and returns plain text. Review automatically requests a
missing preview on item selection. The web service stores that preview
separately from the canonical capture. Sending it to a model remains part of
the explicit Generate summary action.

## Consequences

The outbox belongs to one browser and origin until the server acknowledges
the capture. Browser storage clearing can discard queued items. A stable
request ID makes acknowledged and interrupted writes safe to replay.
Clearing site data can also remove unfinished captures. When the browser
cannot store a draft, keep the editor usable and disclose this beside it.

Quick Capture reuses the Library and Task queues. Project and Quest captures
use a separate IndexedDB database so existing clients can still open their
queues. Each request freezes its type and payload before it posts to the
existing create endpoint. Replay keeps the same request ID and clears only
the matching draft after acknowledgement.

Project-linked Task and Quest captures use the workspace queue logic in a
separate IndexedDB database. Earlier tabs issue requests from the legacy stores
without project IDs. The linked queue freezes the project ID with the content
and retains the capture for editing if the server rejects the selected project.

Copies belong to one browser and origin. The reader shows the last successful
check, and a disconnected or failed refresh can leave older data visible.
Browser data clearing or eviction can remove the copies. Updates must preserve
compatible copies and scope any incompatible-record handling to the snapshot
store. Change the worker cache revision when changing offline shell behavior
so an interrupted install leaves the earlier cache usable.

Changing the CA requires redistributing the new public root to Android
clients. Preserve the CA volume across release changes and keep signing
material in the private operations backup.
