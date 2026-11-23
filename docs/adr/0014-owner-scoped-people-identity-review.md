# ADR 0014: Owner-scoped people with explicit identity review

## Status

Accepted for M25-01.

## Decision

People are separate owner-scoped records with stable IDs. Display names and
aliases are compared only after exact Unicode-normalized, case-insensitive
matching; equal names are never a reason to merge. Candidate evidence is
stored in deterministic pair order, and an owner must explicitly choose
`keep_separate` or `approval_for_later_merge`. Decisions append history and do
not rewrite person IDs or future relationship links.

Person fields are versioned snapshots. Optional field-level provenance points
to canonical Library item IDs, while notes and contact channels remain
private to the explicit People view. People are not added to default Library
search or agent scopes. M26 may add relationship and batch provenance tables
without changing this identity boundary.

## Consequences

The first slice can safely record two distinct people with the same name and
surface ambiguous aliases without automated external actions. Candidate
reconciliation is additive and retains a prior decision when evidence is
refreshed. A later merge workflow must be a separate, approved migration and
must preserve this history.
