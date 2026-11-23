# M25-02 — Interactions and canonical related work

This slice extends the owner-scoped people records from M25-01 at commit
`22140ec`. It is a design handoff only. Implementation waits for independent
schema review. Reserve migration `0024_people_interactions.sql`; do not change
the M25-01 migration or readiness work.

## Scope and invariants

- An interaction belongs to exactly one owner-scoped person. It has an explicit
  occurrence timestamp, a short channel label, summary text, and an optional
  follow-up date. It is a personal record, not a sales-pipeline activity.
- Interaction edits use an optimistic integer `version`. Each successful
  version is snapshotted; a stale edit returns the current record with HTTP
  409 and does not overwrite it.
- A source note is optional for a manually recorded interaction. When present,
  `source_item_id` and `source_item_version` identify the canonical Library
  item and the version known at import/capture time. A supplied source version
  must be positive and match the owner’s current Library version when the
  reference is first admitted, using the M25-01 validation rule.
- Provenance is append-only. Correcting an interaction never removes earlier
  source evidence. Each imported field may retain source item, source version,
  source locator, and an opaque import batch key; no filesystem path, contact
  value, provider credential, or real vault data is stored in fixtures.
- Person IDs remain distinct from Library, project, and quest IDs. Relationship
  deletion removes only the relationship record; target and person rows remain.
- No interaction or contact data is added to default search or agent context in
  this slice. M25-03 owns explicit privacy selection and follow-up actions.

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
source_item_version INTEGER null, check null or > 0
source_locator TEXT not null default ''
import_batch_key TEXT null
recorded_at TIMESTAMPTZ not null
```

The DAL validates source ownership and canonical version before insert. The
dedupe key is `(interaction_id, field_name, field_key, source_item_id,
source_locator, import_batch_key)` after normalizing absent text to `''`.
`import_batch_key` is nullable for a manually attached source; an importer
must supply its stable batch key. A later correction appends a new source row
and never rewrites the old one.

### `person_relationships`

One canonical relationship table with three real foreign keys avoids an
unvalidated `target_id` polymorphic reference while keeping the API uniform:

```text
id UUID primary key
owner_key TEXT not null default 'local'
request_id UUID not null unique
person_id UUID not null references people(id) on delete cascade
library_item_id UUID null references content_items(id) on delete cascade
project_id UUID null references projects(id) on delete cascade
quest_id UUID null references quests(id) on delete cascade
created_at TIMESTAMPTZ not null
check (num_nonnulls(library_item_id, project_id, quest_id) = 1)
```

Add one partial unique index per target column:

- `(owner_key, person_id, library_item_id)` where `library_item_id is not null`
- `(owner_key, person_id, project_id)` where `project_id is not null`
- `(owner_key, person_id, quest_id)` where `quest_id is not null`

The DAL locks and owner-checks the person and target before insert/delete. A
relationship to an archived target is readable; writes follow the existing
workspace rule and reject targets that are not available for editing. No link
operation mutates the target record.

### Schema review questions

1. Is a nullable `source_item_id` on the current interaction projection the
   right balance, with field-level provenance carrying the full evidence set?
2. Should `import_batch_key` be required for all imported provenance rows, or
   should the importer use a separate batch table in M26?
3. Should relationship rows gain append-only removal records in M25-02, or is
   an explicit idempotent delete sufficient until M25-03 privacy controls?
4. Confirm `DATE` for follow-up (timezone-independent owner intent) versus a
   timestamp. Do not add time-of-day unless a product requirement requires it.

## DAL and API contract

Keep SQL in `lib/db/people-interactions.ts` (or one similarly scoped DAL
module), reusing M25-01 owner and source validation. Do not expose direct
database objects to route handlers.

### Interactions

- `GET /api/people/:personId/interactions` returns current interactions ordered
  by `occurred_at desc, id`, each with source summary and provenance count.
- `POST /api/people/:personId/interactions` accepts
  `{requestId, occurredAt, summary, channel, followUpOn?, sourceItemId?,
  sourceItemVersion?, provenance[]}`. It returns `201` for a new row, `200`
  for an exact replay, `409` for an altered request ID, and `400` for invalid
  dates, blank summary/channel, foreign source, or noncanonical source version.
- `PATCH /api/people/:personId/interactions/:interactionId` requires the
  current `version`; fields are partial, source provenance is append-only,
  and a stale version returns `409` with the current interaction.
- `GET /api/people/:personId/interactions/:interactionId` returns the current
  row, snapshots, and all retained provenance for review.

### Relationships

- `GET /api/people/:personId/relationships` returns grouped `library`,
  `projects`, and `quests`, with stable IDs, titles, status/state, and created
  timestamps. Contact channels are never included in this response.
- `POST /api/people/:personId/relationships` accepts
  `{requestId, targetKind: 'library'|'project'|'quest', targetId}`. Exact
  replays are idempotent; an altered request ID conflicts. Duplicate active
  links return the existing canonical row.
- `DELETE /api/people/:personId/relationships/:relationshipId` deletes only
  the link after owner/person validation. A missing link is an idempotent 404;
  the target and person remain unchanged.
- All writes reject cross-origin requests and fail closed to the local owner,
  matching existing people/workspace routes.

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

1. Create one person, two Library notes (a memory note and an imported source),
   one project, and one open quest. POST an interaction dated in the past with
   channel `email`, summary, follow-up date, imported source item/version,
   source locator, and batch key. GET shows the exact date, summary, channel,
   follow-up, source link, and provenance.
2. PATCH the interaction with a corrected summary and a second provenance row.
   Assert version increments, the original provenance remains, and a stale
   PATCH returns `409` without changing the current summary.
3. POST person relationships to the memory note, imported source, project, and
   open quest. Assert one canonical row per target, repeated identical POST is
   idempotent, and altered request payload conflicts. GET returns all four in
   the correct groups.
4. Delete only the memory-note relationship. Assert the person, both notes,
   project, quest, and interaction remain; GET omits only that link.
5. Attempt foreign-owner source/target IDs, invalid source versions, a blank
   summary, an invalid date, and a two-target relationship. Assert fail-closed
   `400`/`404` responses and no partial rows.
6. Browser checks run the same fixture at desktop and phone widths. Cover
   disclosure keyboard use, labeled interaction creation, related-work links,
   remove-link confirmation, a stale conflict, empty state, and no horizontal
   overflow. Search and agent-context fixtures assert contact details and
   interactions stay absent unless a later explicit M25-03 selection permits
   them.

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

No code or migration should land until the four schema review questions are
resolved. If the relationship target design changes, update this contract
before implementation so route and fixture work do not drift.
