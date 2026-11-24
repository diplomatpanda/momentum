# ADR 0031 — Generated review collections preserve review history

## Decision

Extend the manual collection contract in ADR 0018 with one native rule.
The rule matches active canonical Library items by normalized Stage and sorts
by numeric Priority. Missing priorities sort last and item IDs break ties.
Manual pins keep their order at the start of the list.

Saving a rule requires its current server preview. A click on Refresh runs
the saved rule in a serializable transaction. The collection version protects
concurrent decisions and pins. Canonical member IDs and decisions survive an
item leaving and re-entering the generated results.

Each successful refresh records one action receipt and an immutable proof.
The proof stores the normalized rule, source evidence, ordered candidate
snapshot, and membership diff. A retry reads the stored proof and current
collection. Recovering a collection validates the recorded evidence and
restores the stored rows. This preserves historical ordering when a source
changes after a refresh.

A native rule can have a source note. Preview obtains that note's text and
version from the workspace. A changed or unavailable linked note requires
review before refresh. The recognized Stage and Priority rule is the
executable definition. Authored query text is inert provenance.

## Release boundary

The additive `0038_generated_collection_persistence` migration extends
`0025_review_collections`. Promotion depends on packaged recovery and
retained-schema verification. Real vault imports and their per-batch
approval remain M26 work. [M23 closeout](../planning/m23-linked-notes-and-collections.md)
