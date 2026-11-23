# ADR 0018: Manual review collections retain canonical Library identity

## Status

Accepted for the first M23-03 slice.

## Context

M23 needs a durable, owner-scoped way to collect Library material for manual
review without creating a second copy of note content or silently granting an
agent an access path. Reviewers need stable order, explicit decisions,
stale-data protection, and reversible archive behavior. Requests may be
retried after a network interruption, so a request ID must also bind the
original payload.

## Decision

Use `review_collections`, `review_collection_members`, and
`review_collection_action_receipts` in migration 0025. A member references the
canonical `content_items` row by owner and ID and stores only the observed
version/status snapshot. Owner-composite foreign keys make ownership part of
the relationship; collection deletion cascades to its members, while
canonical item deletion is restricted. Removed members and their decisions
remain durable, and a partial unique index permits only one active member at
each position.

Create and mutation operations run through a collection-version compare and
swap. Reorder first moves active positions into a disjoint temporary range,
then assigns the requested complete order in the same transaction. Each
request stores a SHA-256 payload receipt and bounded collection
identity/version metadata. An identical replay re-reads the current canonical
collection without mutating it; a different payload for the same request ID
conflicts. This avoids multiplying full member views while reporting an honest
current version. The migration constrains the receipt JSON shape to those two
metadata fields.

The first UI is explicit manual review only: add canonical Library items,
reorder, remove, accept/defer/dismiss, archive and restore. Decisions are
collection-local. There is no filter execution, agent access, provider call,
or implicit Library/project/quest write.

## Consequences

Review URLs can reopen the same canonical items and detect version drift. The
schema preserves the evidence needed for later export/recovery work, at the
cost of retaining removed members and receipts. Future generated/filter
collections and additional source kinds must extend this contract rather than
copying content or bypassing explicit owner review.
