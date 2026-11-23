# ADR 0017 — Canonical note graph read model

Accepted for M23-01.

Note relations are additive, local-owner records keyed by a stable relation ID
and caller/import metadata. Each row preserves the source content-item ID,
source version and checksum, occurrence locator, and the exact authored target,
fragment and label. A nullable canonical target is accompanied by explicit
resolved, ambiguous or unresolved status and canonical candidate IDs. No
relation read performs target guessing or path resolution.

Forward links use `source_item_id`; backlinks use `target_item_id`. Both reads
are bounded and ordered by the stable occurrence locator and relation ID.
Content-item archive and title changes do not alter IDs or relation rows. The
read model therefore follows the same canonical item after restore or rename.

The resolver write boundary is idempotent for the same caller payload. A
changed payload requires the current relation version and increments it by
compare-and-swap; stale writers receive a conflict. Retiring a relation keeps
its ID and provenance while removing it from active graph reads. Source and
candidate IDs must belong to the local owner, and candidate lists are bounded.

The context view re-reads current bodies only for an explicitly resolved
target. Heading and block matching is deterministic: one match is resolved,
duplicates are ambiguous, and no match is missing. Source context is a bounded
plain-text window around its occurrence locator. Source checksum/version drift
is reported as stale; the route never returns a full source body. Unresolved
rows expose authored text and canonical candidates without target links or
filesystem paths.

M26's dry-run resolver owns relative-link/alias matching and must emit this
contract as a later follow-up. M23 does not edit the dry-run CLI or create
provider, vault, or autonomous write behavior.
