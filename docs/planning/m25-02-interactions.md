# M25-02 — Interactions and canonical related work

This slice extends the owner-scoped people records from the shipped M25-01
release (`376bcf4`, merged to main as `2e8de95`). It is a design handoff only.
Implementation waits for independent schema and compatibility review. Reserve
migration `0024_people_interactions.sql`; do not change the M25-01 migration or
readiness work in this slice. The R9 held-`0022` pattern remains a held slot:
do not consume, renumber, or silently skip a held migration. Before coding,
reconcile the authoritative migration ledger and exact public-table inventory
against the latest shipped main.

## Scope and invariants

- An interaction belongs to exactly one owner-scoped person. It has an explicit
  occurrence timestamp, a short channel label, summary text, and an optional
  follow-up date. It is a personal record, not a sales-pipeline activity.
- Interaction edits use an optimistic integer `version`. Each successful
  version is snapshotted; a stale edit returns the current record with HTTP
  409 and does not overwrite it.
- A source note is optional for a manually recorded interaction. When present,
  `source_item_id` and `source_item_version` identify the canonical Library
  item and the version known at import/capture time; they are an all-or-none
  pair in every persisted projection and request. A supplied source version
  must be positive and match the owner’s current Library version when the
  reference is first admitted, using the M25-01 validation rule.
- Provenance is append-only. Correcting an interaction never removes earlier
  source evidence. Each imported field may retain source item, source version,
  source locator, and an opaque import batch key. Imported provenance always
  includes a positive source-item version; no filesystem path, contact value,
  provider credential, or real vault data is stored in fixtures.
- Person IDs remain distinct from Library, project, and quest IDs. Relationship
  removal keeps the stable link row and version, writes append-only removal
  history, and never deletes the target or person rows.
- No interaction or contact data is added to default search or agent context in
  this slice. M25-03 owns explicit privacy selection and follow-up actions.
- M20 export does not silently omit People, interactions, relationships, or
  their removal history. Until M25-04 ships an approved portable record
  contract, an export/restore that encounters those records fails closed with
  an explicit unsupported-record result; it does not export a partial bundle.

## Migration 0024 proposal

### `person_interactions`

```text
id UUID primary key
owner_key TEXT not null default 'local'
request_id UUID not null unique
person_id UUID not null references people(id) on delete cascade
occurred_at TIMESTAMPTZ not null
summary TEXT not null, check length(btrim(summary)) > 0
channel TEXT not null, check length(btrim(channel)) between 1 and 80
follow_up_on DATE null
source_item_id UUID null references content_items(id) on delete restrict
source_item_version INTEGER null, check null or > 0
version INTEGER not null default 1, check > 0
created_at TIMESTAMPTZ not null
updated_at TIMESTAMPTZ not null
check ((source_item_id is null) = (source_item_version is null))
```

Indexes:

- `(owner_key, person_id, occurred_at desc, id)` for person detail and recent
  interaction reads.
- `(owner_key, follow_up_on, id)` for the M25-03 follow-up view; null dates
  naturally fall out of that view.
- `(owner_key, source_item_id, id)` for source-note back references.

`request_id` makes POST replay safe. A replay with the same ID and different
interaction payload is a conflict, matching the M25-01 create contract.

### `person_interaction_versions`

Append-only full snapshots, modeled after `person_versions`:

```text
id UUID primary key
owner_key TEXT not null default 'local'
interaction_id UUID not null references person_interactions(id) on delete cascade
version INTEGER not null, unique (interaction_id, version)
occurred_at TIMESTAMPTZ not null
summary TEXT not null
channel TEXT not null
follow_up_on DATE null
source_item_id UUID null
source_item_version INTEGER null
recorded_at TIMESTAMPTZ not null
check ((source_item_id is null) = (source_item_version is null))
```

The current interaction row is the read projection; snapshots preserve what
the owner actually corrected without changing its stable ID.

### `person_interaction_sources`

Append-only field-level evidence for imported or corrected interactions:

```text
id UUID primary key
owner_key TEXT not null default 'local'
interaction_id UUID not null references person_interactions(id) on delete cascade
field_name TEXT not null check in
  ('occurred_at','summary','channel','follow_up_on','source_item_id')
field_key TEXT not null default ''
source_item_id UUID not null references content_items(id) on delete restrict
source_item_version INTEGER not null, check source_item_version > 0
source_locator TEXT not null default ''
import_batch_key TEXT null
recorded_at TIMESTAMPTZ not null
```

The DAL validates source ownership and canonical version before insert. The
dedupe key is `(owner_key, interaction_id, field_name, field_key,
source_item_id, source_item_version, source_locator,
coalesce(import_batch_key, ''))`; implement it as a PostgreSQL unique
expression index so two concurrent inserts cannot both win when
`import_batch_key` is null. `import_batch_key` is nullable only for a manually
attached source; an importer must supply its stable batch key. A later
correction appends a new source row and never rewrites the old one.

The index is part of the migration contract, not an application-only check:

```sql
CREATE UNIQUE INDEX person_interaction_sources_dedupe_uq
  ON person_interaction_sources (
    owner_key, interaction_id, field_name, field_key, source_item_id,
    source_item_version, source_locator, coalesce(import_batch_key, '')
  );
```

### `person_relationships`

One canonical relationship table with three real foreign keys avoids an
unvalidated `target_id` polymorphic reference while keeping the API uniform:

```text
id UUID primary key
owner_key TEXT not null default 'local'
request_id UUID not null unique
person_id UUID not null references people(id) on delete restrict
library_item_id UUID null references content_items(id) on delete restrict
project_id UUID null references projects(id) on delete restrict
quest_id UUID null references quests(id) on delete restrict
version INTEGER not null default 1, check (version > 0)
removed_at TIMESTAMPTZ null
removed_request_id UUID null
created_at TIMESTAMPTZ not null
updated_at TIMESTAMPTZ not null
check (num_nonnulls(library_item_id, project_id, quest_id) = 1)
check ((removed_at is null) = (removed_request_id is null))
```

Add one partial unique index per target column:

- `(owner_key, person_id, library_item_id)` where `library_item_id is not null and removed_at is null`
- `(owner_key, person_id, project_id)` where `project_id is not null and removed_at is null`
- `(owner_key, person_id, quest_id)` where `quest_id is not null and removed_at is null`

Relationship removal history is append-only and retains the original stable
link identity and version:

```text
person_relationship_removals
  id UUID primary key
  owner_key TEXT not null default 'local'
  relationship_id UUID not null references person_relationships(id) on delete restrict
  relationship_version INTEGER not null check (relationship_version > 0)
  request_id UUID not null unique
  removed_at TIMESTAMPTZ not null
  UNIQUE (relationship_id, relationship_version)
```

Deleting a link locks the owner/person/link row, checks the current version,
sets `removed_at` and `removed_request_id`, increments the projection version,
then appends one removal row in the same transaction. A retry with the same
`requestId` is idempotent only for the same person, relationship, target,
request payload, and removal version; an altered target or replay payload
returns `409` without a second history row. A stale version returns `409`
without changing either row. Active relationship reads omit tombstones by
default, while M25-04 portable recovery includes both the stable relationship
projection and every removal row. Re-adding a target creates a new
relationship ID; the old ID and its removal history remain recoverable.

Physical deletion of a person, canonical target, relationship projection, or
removal history is restricted while a relationship reference exists. Archive
the person or target, or remove the link through the versioned tombstone path;
do not add a hard-delete escape hatch that loses recovery history. The removal
table has no update/delete DAL operation and is append-only; any future purge
would require an explicit retention decision outside M25-02.

The DAL locks and owner-checks the person and target before insert/delete. A
relationship to an archived target is readable; writes follow the existing
workspace rule and reject targets that are not available for editing. No link
operation mutates the target record.

### Source and version semantics

The interaction source pair has explicit stale/change/clear behavior:

- Omitting both source fields preserves the current pair. Supplying only one
  field is `400`; `sourceItemId` and `sourceItemVersion` must be supplied
  together, including when either value is null.
- A new or changed non-null pair must name a local canonical Library item and a
  positive version equal to its current version. A version that was valid when
  drafted but is now stale returns `409 source_stale` before any interaction,
  snapshot, or provenance write.
- Supplying both fields as null explicitly clears the current source projection.
  It does not remove snapshots or append-only provenance, so review and M25-04
  recovery can still explain the earlier source.
- Imported provenance rows always require `source_item_version`; a source ID
  without its version is invalid even when the current interaction source is
  otherwise empty.

### Schema review questions

1. Confirm the `source_item_id`/`source_item_version` all-or-none constraint and
   the explicit clear behavior above.
2. Confirm that imported provenance requires a source version while manually
   attached evidence may omit only the batch key.
3. Confirm the tombstone plus append-only removal table and the M25-04 recovery
   shape rather than active-only relationship export.
4. Confirm `DATE` for follow-up (timezone-independent owner intent) versus a
   timestamp. Do not add time-of-day unless a product requirement requires it.

## M20 readiness, storage, and compatibility gate

M25-02 does not alter M20 code, but its schema is not implementation-ready
until the following handoff is accepted. The shipped M20 contract uses an
explicit disposable destination (`momentum_m20_*`), exact migration IDs, and
exact public-table inventory. M25-04 must extend that attestation for 0024;
there is no permissive “at least these tables” check.

The 0024 readiness check must also issue `LIMIT 0` schema probes for all five
new public tables (`person_interactions`, `person_interaction_versions`,
`person_interaction_sources`, `person_relationships`, and
`person_relationship_removals`) and verify the M24 private asset-storage
capability before reporting ready. A migration row without its table, an extra
table without its migration, or an unavailable/non-private managed asset root
is unavailable, not a degraded ready state.

At the first M25-02 review, the compatibility fixture must use the latest
shipped main schema through `0021_people_identity`, including M23 `0020` and
the six existing People tables. The held `0022` slot remains unavailable until
its owner and migration ledger entry are resolved. Once 0024 is implemented,
readiness must require the authoritative ordered migration set including
`0024_people_interactions` and the exact new interaction, snapshot,
provenance, relationship, and removal-history tables. Missing, duplicate,
unknown, or out-of-order migration IDs, and any missing or extra public table,
fail closed.

The first compatibility fixture path is the M20 disposable restore test:
`tests/m20-restore.test.mjs`, extended in M25-04 with a neutral
`momentum_m20_people_interactions` database and an explicit private
`assetRoot`. The fixture includes one canonical memory note, one imported
source note, one person, one interaction, one project, one open quest, one
active relationship, and one removed relationship with its removal history.
The memory note is the ordinary Library `Note` with the M23 canonical
normalized `memory` tag, never a new `Memory` kind or a title/folder heuristic.

The gate has two exact modes, both checked before asset publication or database
inserts:

1. **Initial/empty.** After schema and table attestation, all People and M25
   interaction/relationship tables are empty; operational tables are empty;
   managed asset blob/attachment tables are empty; and every other product
   table is either empty or the exact canonical seeded identity allowed by the
   existing M20 contract. A nonempty People or interaction state fails before
   any asset or workspace write.
2. **Replay/nonempty.** A destination is accepted only when every existing
   exported row, including versions, source pairs, provenance rows, stable
   relationship IDs, tombstones, removal versions and timestamps, matches the
   validated bundle exactly. Any extra, missing, or changed row fails before
   publishing bytes or inserting references; it is never merged, dropped, or
   silently overwritten.

The restore sequence validates the bundle and explicit private asset root,
attests schema/inventory, acquires the disposable restore lock, and evaluates
the empty/equal mode before provisioning assets. It rechecks the same gate
under the write transaction before inserting database rows. Only M25-04 may
add People/interaction records to M20 export/restore; until then, encountering
one is an explicit unsupported-record failure. Staged files left by a failed
post-gate transaction are classified by the existing M24 storage recovery
contract and never become database-visible references.

## DAL and API contract

Keep SQL in `lib/db/people-interactions.ts` (or one similarly scoped DAL
module), reusing M25-01 owner and source validation. Do not expose direct
database objects to route handlers.

### Interactions

- `GET /api/people/:personId/interactions` returns current interactions ordered
  by `occurred_at desc, id`, each with source summary and provenance count. The
  person lookup and interaction query both require `owner_key='local'`; a
  foreign-owner person is indistinguishable from not found.
- `POST /api/people/:personId/interactions` accepts
  `{requestId, occurredAt, summary, channel, followUpOn?, sourceItemId?,
  sourceItemVersion?, provenance[]}`. It returns `201` for a new row, `200`
  for an exact replay, `409` for an altered request ID, and `400` for invalid
  dates, blank summary/channel, or foreign source. A source version that was
  valid but changed before admission returns `409 source_stale`.
- `PATCH /api/people/:personId/interactions/:interactionId` requires the
  current `version`; fields are partial, source provenance is append-only,
  and a stale version returns `409` with the current interaction.
- `GET /api/people/:personId/interactions/:interactionId` returns the current
  row, snapshots, and all retained provenance for review, after checking both
  the person and interaction owner in the same transaction.

### Relationships

- `GET /api/people/:personId/relationships` returns grouped `library`,
  `projects`, and `quests`, with stable IDs, titles, status/state, and created
  timestamps. It filters `removed_at is null`, requires the same local-owner
  person/relationship predicates, and never includes contact channels.
- `POST /api/people/:personId/relationships` accepts
  `{requestId, targetKind: 'library'|'project'|'quest', targetId}`. Exact
  replays are idempotent; an altered request ID conflicts. Duplicate active
  links return the existing canonical row.
- `DELETE /api/people/:personId/relationships/:relationshipId` accepts
  `{requestId, version}`. It requires the current relationship `version`, binds
  `requestId` to `removed_request_id` and the append-only removal row, and
  writes both after owner/person/target validation. A missing link is an
  idempotent 404; the target and person remain unchanged. The stable
  relationship ID is never physically deleted.
- All writes reject cross-origin requests and fail closed to the local owner,
  matching existing people/workspace routes.

Both collection endpoints and every mutation must apply the owner predicate to
the person and child/target row; checking only the path ID is insufficient.
Search and agent-context routes are unchanged in this slice and must not join
People, interactions, relationships, contact channels, or removal history by
default.

## UI handoff

Extend the existing People surface in `components/people-view.tsx`; do not add
a new top-level navigation destination or a marketing/pipeline view.

- Each person card gains a keyboard-operable disclosure titled
  **Interactions and related work**. The collapsed card keeps the existing
  identity review and contact display unchanged.
- The expanded panel shows recent interactions first, with local date/time,
  channel, summary, optional follow-up date, and a source-note link. A small
  form creates an interaction with labeled date, channel, summary, optional
  follow-up date, and source-note picker. It never sends or contacts anyone.
- Related work is grouped into Library, Projects, and Quests. Each title links
  to the existing detail route. Remove-link controls are explicit, keyboard
  accessible, and announce the result; they do not delete target records.
- A stale edit preserves the user’s draft, reports the conflict, and offers
  reload/reapply. Empty, unavailable, archived-target, and source-missing
  states are explicit and do not invent data.
- At 320/393/768/1024/1440px, cards wrap without horizontal overflow. Focus,
  `Esc`, reduced motion, and touch targets follow the existing People/Library
  patterns.

## Synthetic acceptance and fixtures

Use UUIDs and neutral labels only (for example, `M25 Person A`, `Memory note
one`, and `Imported source`). No personal email, phone, or provider context.

1. Create one person, two Library `Note`s (a canonical `memory`-tagged note and
   an imported source), one project, and one open quest. POST an interaction
   dated in the past with channel `email`, summary, follow-up date, imported
   source item/version, source locator, and batch key. GET shows the exact date,
   summary, channel, follow-up, source link, and provenance. Assert that a
   `Memory` kind or title-only/folder-only classification is not accepted as a
   substitute for the canonical `Note` plus `memory` tag.
2. PATCH the interaction with a corrected summary and a second provenance row.
   Assert version increments, the original provenance remains, and then apply
   two corrections with distinct source versions. Both versioned provenance
   rows remain and a concurrent duplicate correction is deduped by the unique
   key. A stale PATCH returns `409` without changing the current summary.
   Exercise omitted source fields (preserve), an all-null pair (clear), each
   half-tombstone pair (`sourceItemId` null with a version and a version null
   with an ID, both `400`), and a changed source whose version is stale
   (`409 source_stale`).
3. POST person relationships to the memory note, imported source, project, and
   open quest. Assert one canonical row per target, repeated identical POST is
   idempotent, and altered request payload conflicts. GET returns all four in
   the correct groups.
4. Remove only the memory-note relationship with `{requestId, version}`. Assert
   the stable link row remains with a removal version and append-only history,
   the person, both notes, project, quest, and interaction remain, and the
   active GET omits only that link. Repeat the same request concurrently and
   assert one removal history row and an idempotent replay. Reuse the request
   ID with an altered target or version and assert `409`; use a stale removal
   version and assert `409` with no new history row. Attempt both half-
   tombstones (`removed_at` without `removed_request_id`, then the inverse) and
   assert the exact-null-pair check rejects each.
5. Attempt foreign-owner person/source/target IDs, invalid source versions, a
   blank summary, an invalid date, and a two-target relationship. Assert both
   interactions and relationships endpoints fail closed with `400`/`404`
   responses and no partial rows. Attempt an owner-legal physical delete of a
   person or canonical target that still has a relationship and assert the
   `RESTRICT` failure; archive remains the supported path. Search and
   agent-context requests containing the synthetic person, interaction,
   contact, relationship, and removal labels must return none of those fields
   unless a later explicit M25-03 selection is supplied.
6. Browser checks run the same fixture at desktop and phone widths. Cover
   disclosure keyboard use, labeled interaction creation, related-work links,
   remove-link confirmation, a stale conflict, empty state, and no horizontal
   overflow. The first M20 compatibility fixture additionally runs the empty
   and exact-replay gates before any private asset or database write.

## Files expected after approval

```text
migrations/0024_people_interactions.sql
lib/db/schema.ts
lib/db/people-interactions.ts
app/api/people/[id]/interactions/route.ts
app/api/people/[id]/interactions/[interactionId]/route.ts
app/api/people/[id]/relationships/route.ts
app/api/people/[id]/relationships/[relationshipId]/route.ts
components/people-view.tsx
styles/people.css (or existing people styles)
tests/m25-interactions.spec.ts
```

No code or migration should land until the source-pair, provenance-dedupe,
relationship-history, follow-up-date, and M20 compatibility questions above
are resolved by an independent reviewer. If the relationship target design
changes, update this contract before implementation so route and fixture work
do not drift.
