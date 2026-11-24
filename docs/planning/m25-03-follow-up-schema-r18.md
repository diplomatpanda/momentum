# M25-03 follow-up schema rehearsal

This held slice owns migration `0035_people_followups_privacy`. It adds the
follow-up projection fields, per-version historical fields, and append-only
action receipt table. The receipt is held with the schema until its owner-scoped
DAL is released. This slice does not add an HTTP route, UI, agent capability,
export format, restore support, or provider access.

## Compatibility decision

The pre-M25 writer may continue ordinary interaction metadata edits. A legacy
insert with a dated `follow_up_on`, or any legacy change to follow-up state, is
rejected atomically unless the transaction has the explicit local
`momentum.follow_up_writer = 'm25'` marker. A legacy metadata edit on an active
interaction is allowed; its new snapshot inherits the parent follow-up state.
This marker is reserved for the future M25 action DAL and is not a runtime
enablement mechanism in this slice.

The migration derives every historical version from that version's own
`follow_up_on`. It never copies the current projection into old snapshots.
The action table enforces owner/person/interaction identity with composite
foreign keys, version increment pairing, hash shapes, and database-level
update/delete rejection. The direct-writer trigger requires the projection to
still equal the receipt's expected version; the DAL inserts the next snapshot,
receipt (including result timestamps for exact replay), and then performs its
own compare-and-set projection update in one transaction.

## Rollback rehearsal

The migration runner has no destructive down migration. Before any release,
run the following only against a disposable PostgreSQL database:

1. Start from the authoritative schema through `0024`, create interaction
   versions with two different historical follow-up dates, and apply `0035`.
2. Verify both snapshot dates and derived statuses, then exercise the old
   application image: metadata-only edits remain possible, dated follow-up
   writes fail with no projection or snapshot change, and undated metadata
   creates remain readable.
3. Exercise action-table identity, append-only checks, direct-writer version
   fencing, and exact receipt replay with synthetic fixture rows and the
   owner-scoped DAL.
4. Run the old image read-only against the migrated clone, preserve the new
   rows for diagnosis, redeploy the forward image, and verify the rows remain
   intact. Do not drop columns, action rows, or snapshots.

M20 remains fail-closed for this held migration. No M20 validator or generic
restore inventory is widened here; any destination containing `0035` must be
rejected before asset publication or workspace writes until a separate M25-04
portable People contract is approved.
