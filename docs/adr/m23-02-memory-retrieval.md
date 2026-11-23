# M23-02 memory retrieval

## Status

Proposed for independent review before the first retrieval slice.

## Classification and dates

Use the saved Library note as the canonical memory record. The explicit
normalized tag `memory` makes an active local Note eligible. The owner can
use the existing tag editor to classify or remove a memory. An accepted
M26 mapping may set that tag while preserving the original body, capture
metadata and source relationships.

An optional `memory/date/YYYY-MM-DD` tag records a Gregorian civil date.
Use it for an owner-entered date or an explicit confirmed source date.
Capture and update timestamps retain their existing meanings. An unset
date stays empty. Multiple or invalid dated tags leave the memory visible
with a review state and omit it from date-filtered matches until corrected.

The existing Library tag limits apply. Both tags serialize through the
current M20 canonical Note representation. Keep the raw source date and
source occurrence in M26 provenance alongside any accepted normalized tag.

## Retrieval and links

Expose a Memories link inside the saved Library and a direct
`/library/memories` route. Use the existing dark Library controls and
canonical item-detail links. Project and quest pages can link to the same
route with their respective ID filters.

- Date filters use inclusive civil dates and require a unique valid memory date.
- Project filters match explicit project Library membership or an explicit
  quest source or Library link under that project. Show which link matched.
- Quest filters match that quest’s canonical source item or Library membership.
- Tag filters use normalized exact tags. Text filters reuse the existing
  Library text matching and escaping.
- Combine supplied filters and apply eligibility and owner predicates in
  the query before ranking and the result cap. Scope associations through
  both local endpoints. Sort deterministically and return at most 25
  results plus the existing capped-result indication.
- Labels explain the specific date, tag, text or relationship match and open
  the original Library item. Canonical note relations provide existing
  context links where present. Archived or unavailable links have a visible
  state and preserve source identity.

Person filtering follows an explicit M25-02 `person_relationships` Library
link after its contract is shipped. Profile field provenance explains a
profile field. Keep those links out of person-based memory results until an
explicit relationship exists. Reuse the same canonical note and its date,
and link back to it from the person view.

Opening Memories reads workspace records. Agent use follows the existing
explicit context selection, scope preview and server-side permission checks.

## Acceptance

- Find a dated memory through its project or quest without its title. Date
  boundaries, exact tag matches and literal text filters return the expected
  canonical ID. All result reasons are grounded in the selected filters.
- A tagged undated memory appears in unfiltered results. An unclassified
  Note stays in Browse. Invalid or conflicting date tags never supply a date.
- Foreign-owner associations and archived Notes do not surface in the active
  retrieval query. A bounded result list stays deterministic across reloads.
- At 393px and desktop, the Memories controls work with keyboard and touch,
  show clear empty states and open the original item with its source context.
- Synthetic export and clean restore preserve the canonical item, both tags,
  source context and project or quest associations. The explicit Person
  relationship proof and accepted vault batch follow M25-02 and M26 approval.

[M23 plan](../planning/m23-linked-notes-and-collections.md) ·
[M8 workflow evidence](../vault-audit/workflow-map.md) ·
[M8 memory acceptance scenario](../vault-audit/scenarios.md)
