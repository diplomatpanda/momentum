# ADR 0037: Weekly reviews reuse Movement Review enrollment

## Decision

Weekly review membership is a projection of the canonical Movement Review
queue. Adding a Note or legacy Review wrapper to a week enrolls or requeues its
existing `movement_review_items` row in the same database transaction. Weekly
outcomes and Movement actions append to the corresponding projection/history;
they never create a second content item.

Removing an item from a week leaves it pending in the canonical queue so it is
discoverable again, while the weekly membership is removed. Legacy wrapper
rows are matched by `canonical_source_item_id` and retain their original IDs,
URLs, archive state, and history.

## Consequences

The weekly planner can select legacy pending reviews through `note_features`,
and the Movement Review UI remains the authoritative action surface. The
bridge migration backfills active pending Movement rows without inventing
weekly memberships.
