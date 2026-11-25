# 0009 — Offline capture and source previews

## Decision

Use the existing idempotent Library capture API for synchronization. The
HTTPS capture app keeps its outbox in IndexedDB. Its service worker caches
the stateless Capture, Share, and Offline work documents and their static
assets. The workspace and API stay network-only. An update precaches all
three documents and their assets before taking control.
Android shares enter as drafts and follow the same confirmation and outbox
path as typed captures.

When a document navigation to Hideout fails to reach the network, the worker
redirects to the precached Offline work page. Hideout content stays
network-only, and server HTTP responses are delivered as returned. The
existing Chrome installation identity stays bound to `/capture` while the
manifest launch URL moves to Hideout in a separate release.

Use a separate versioned IndexedDB database to store read-only copies of work
the owner explicitly pins. Return a bounded field projection from the online
snapshot endpoint. A project copy contains the overview, checkpoint, milestones,
and quest summaries. A quest copy contains one quest’s details. The reader
loads only local copies, without mounting the workspace or replaying captures.
Pin and Refresh are explicit online reads. Remove and Clear pinned copies affect
only the snapshot store.

The managed Unraid release terminates HTTPS with its own persistent CA on
the private LAN. The HTTP listener continues to serve online use. The
worker, PostgreSQL, and provider gateway keep their existing network
boundaries.

An isolated fetch service handles requested previews of saved URLs. The
service allows exact approved HTTPS hosts, validates DNS results, pins the
socket to a validated address, bounds time and response size, and returns
plain text. The web service stores that preview separately from the canonical
capture. Reading a preview and sending it to a model are separate owner
decisions.

## Consequences

The outbox belongs to one browser and origin until the server acknowledges
the capture. Browser storage clearing can discard queued items. A stable
request ID makes acknowledged and interrupted writes safe to replay.

Copies belong to one browser and origin. The reader shows the last successful
check, and a disconnected or failed refresh can leave older data visible.
Browser data clearing or eviction can remove the copies. Updates must preserve
compatible copies and scope any incompatible-record handling to the snapshot
store. Change the worker cache revision when changing offline shell behavior
so an interrupted install leaves the earlier cache usable.

Changing the CA requires redistributing the new public root to Android
clients. Preserve the CA volume across release changes and keep signing
material in the private operations backup.
