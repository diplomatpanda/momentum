# 0009 — Offline capture and source previews

## Decision

Use the existing idempotent Library capture API for synchronization. The
HTTPS capture app keeps its outbox in IndexedDB. Its service worker caches
the capture shell and static assets. The workspace and API stay network-only.
Android shares enter as drafts and follow the same confirmation and outbox
path as typed captures.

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

Changing the CA requires redistributing the new public root to Android
clients. Preserve the CA volume across release changes and keep signing
material in the private operations backup.
