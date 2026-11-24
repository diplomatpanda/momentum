# 0014 — Private immutable asset storage

## Decision

M24 attachment metadata is stored in `content_item_attachments` and points to
an immutable blob addressed only by its lowercase SHA-256 checksum. The blob
root is an explicit `MOMENTUM_ASSET_ROOT` private volume. The managed
publisher owns writes and Unraid mounts it read-only for the web service.
The asset volume sits outside static files, browser caches, and agent
workspaces. Missing configuration leaves the workspace available and
blocks asset delivery.

Publication writes bounded bytes to a generated staging filename, flushes the
file, atomically publishes it under the checksum, and verifies the published
checksum before metadata can be committed. A small owner/checksum
ledger records `staged` and `published` states so an interrupted retry leaves
an inspectable staged, published or unreferenced result. Retries reuse an
already verified immutable blob. Source files must be regular, single-link
files with no symbolic-link ancestors. Original source references are
normalized metadata only and never participate in blob lookup.

Path-based imports must provide the checksum declared by the immutable source
snapshot before publication. The opened descriptor is fingerprinted before and
after its bounded read, so an in-place source edit is rejected rather than
silently imported.

File-backed publication, verification, and portable copies use bounded
chunks. Web delivery reads and verifies SHA-256, size, and detected type
before sending headers. It then streams the verified descriptor and closes
it on completion or cancellation. Serving from the descriptor keeps the
response tied to the file whose identity was verified.

An unconfigured instance admits files up to 50 MiB. The managed Unraid
deployment uses 128 MiB and the absolute ceiling is 512 MiB. Import
preflight uses the effective deployment limit. Recovery profiles retain
their existing per-file ceiling and bundle format.

Only PNG and JPEG attachments are eligible for inline delivery. HEIC, video,
PDF and unknown content use an opaque checksum filename and download fallback,
with `nosniff` and a restrictive CSP. Missing or invalid bytes are unavailable;
they are not substituted with simulated content. Unreferenced blobs are
classified for later review and are not automatically deleted.

M26 will reuse this shared immutable byte contract while retaining its source
keys and provenance. M20 will include verified asset references or bytes in its
portable export/restore checks. Operational backup of the private volume and
database remains a separate deployment concern.
