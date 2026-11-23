# M17-03 read-only coordinator preflight

## This slice

The first runtime slice is a read-only transaction boundary in
`lib/db/coordinator-preflight.ts`. It validates the existing version-1
proposal codec, rebuilds the owner selection descriptor from immutable edit
payloads, and checks every selected library, project-checkpoint, and quest
source against its server-derived version and checksum. Source rows are
owner-scoped and active; missing, archived, foreign, stale-version, and
stale-checksum rows fail closed before a destination is returned.

References used by edits but not represented by proposal items are treated as
external. Their project, quest, and milestone endpoints must resolve to local,
non-archived rows. The returned lock plan is deterministic: source references,
projects, quests, and milestones are sorted by stable IDs. The destination is
the disposable `mock` marker only; preflight does not enqueue, assign, grant,
call a provider, read a vault, or write a row.

The test boundary uses an immutable synthetic fixture and a transaction-shaped
mock that rejects every non-`SELECT` statement. It covers selection rebuild,
stable lock ordering, missing/archived/foreign/stale source conflicts, and an
unresolved external endpoint. A real PostgreSQL rehearsal remains a parent
checkout gate because this branch does not require a live or provider
connection.

## Exact next stage

The next implementation must add no behavior to this slice. After an
independent compatibility review identifies a free additive migration after
`0019_quest_grouping`, the apply stage may be designed behind the existing
M17 contract: request/run lock, sorted source locks, M13 graph advisory and
endpoint locks, then owner/archive/version/checksum rechecks and a server-held
selection rebuild. Only that later transaction may call the existing M13
command helpers and append an idempotent receipt. API/UI, coordinator run-kind
dispatch, SQL, queue/provider/vault integration, and portability changes stay
deferred until that stage is separately approved.
