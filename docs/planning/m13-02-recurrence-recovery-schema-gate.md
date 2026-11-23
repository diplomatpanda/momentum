# M13-02 — Recurrence recovery and schema gate

## Decision

The isolated schema slice is now based on the exact Portfolio candidate
`5897337c8215cd4e5919f5c847573b1fdd7c08d4`, with released `0023` template
tables and `0027` portfolio inventory present. Migration `0028_recurrence.sql`
adds only owner-scoped persistence and database constraints; it does not add
a DAL, route, scheduler, worker, materializer, or provider write.

The M20 restore profile still treats recurrence/template records as an
unreleased extension. Recurrence owner execution therefore remains disabled:
schema/fixture work may proceed for review, but no command may write these
tables until the lossless recovery profile and predecessor transaction helper
handoff are integrated.

Owner execution remains disabled. No scheduler, worker, route, provider, or
live write is authorized by this document.

The draft SQL is kept at `migrations/held/0028_recurrence.sql`, outside the
default migration runner. The disposable recurrence fixture applies that file
explicitly, records `schema_migrations.id = '0028_recurrence'` for schema
assertions, and creates the separate `m13-recurrence-v1` runtime marker.
Recurrence routes require that marker and otherwise return a private `503` with
`Cache-Control: no-store`; an old migration-ledger row alone cannot enable
routes. This marker is not a production enablement or a recovery profile.

The held read-only projection in `scripts/m13-recurrence-profile.mjs` reads a
single recurrence, its pinned template closure, occurrences, generated
instance provenance, receipts, and events from one repeatable-read snapshot.
The SQL `recurrence_created` event and `create` receipt use nullable occurrence
fields and a command-specific result shape; the projection normalizes those
two existing SQL shapes to the profile without writing or enabling runtime
recovery. A missing or stale pinned template and any non-`local` owner scope
are rejected before a profile is produced.

The profile and DAL now share one held generated-request codec. Its
domain-separated SHA-256 input is the owner, recurrence ID, immutable
occurrence database ID, and process label; project children additionally use
the pinned child template ID/version/position, while standalone quests use the
pinned quest template ID/version/position. The projection validates those
immutable IDs exactly and never rewrites them or accepts caller-supplied
alternatives. This keeps the disposable round-trip anchored to the actual
materializer recipe while leaving the held schema and runtime gates closed.

The held projection now carries recurrence and occurrence `created_at` and
`updated_at` values as UTC instants, and it refuses a materialized occurrence
whose canonical project/quest rows, source-template provenance, occurrence
key, or generated request linkage cannot be found. Generated project children
are ordered from pinned `quest_templates.position`, never a mutable workspace
sort field. Each materialized occurrence now carries M20-compatible project
and quest records with canonical IDs, request IDs, authored fields, versions,
and timestamps; an explicit recurrence target carries its project record too.
Project/quest event history, source-item closure, and other M20 companion rows
remain outside this profile, so a clean-database restore must add those
closures before it can claim lossless recovery. No row is synthesized by this
projection.

## Required predecessor handoff

Before implementation, the integration branch must provide all of the
following evidence in one clean reviewable checkout:

1. `schema_migrations` contains the released template and portfolio migrations
   and preserves the held inventory; the authoritative migration ledger, not a
   filename, establishes whether `0028` is available.
2. The template schema and DAL are present, owner-scoped, version-checked, and
   transaction-local. The recurrence materializer must call the released
   `insertProjectTx`/`insertQuestTx` helpers inside its outer transaction and
   must not call the public template route or open a nested transaction.
3. The recovery profile accepts template rows and recurrence rows without
   synthesis. Until that profile is released, recurrence tests remain
   disposable and synthetic; no owner-facing command may be enabled.

## Durable schema handoff

When the predecessor gate is met, `0028` must add the following owner-scoped
tables. These are the minimum fields; the final migration must use the
composite owner/id foreign-key style of the released template migration.

`recurrences` stores `id`, `owner_key`, `request_id`, immutable `mode`, pinned
`template_id`/`template_version`, optional versioned target project,
timezone, civil schedule fields, `state`, `version`, and timestamps. Schedule
selectors are constrained by frequency, dates are PostgreSQL `date`, and
`state` is `active`, `paused`, or `archived`.

`recurrence_occurrences` stores `id`, owner and recurrence identity,
immutable `occurrence_key` and `original_scheduled_on`, mutable effective
scheduled/due dates, `state` (`pending`, `materialized`, `skipped`), version,
generated project/quest IDs, and timestamps. It has an unconditional unique
`(owner_key, recurrence_id, occurrence_key)` key and a partial unique
`(owner_key, recurrence_id, effective_scheduled_on)` index for `pending` and
`materialized` rows only. Skipped history does not reserve its old date.

`recurrence_receipts` stores the owner/request identity, command,
canonical payload hash, normalized payload, result JSON, and creation time.
The owner/request pair is unique. A replay returns this row and never creates
a second occurrence, generated row, or event.

`recurrence_events` is append-only and stores owner/recurrence/occurrence
identity, request ID, event type, recurrence/occurrence/instance versions,
original and effective dates, due dates, pinned template identity, payload
hash, details, and creation time. `(owner_key, request_id, event_type)` is
unique. Project-linked creation may also retain the ordinary project event;
standalone quests must use this recurrence event table rather than inventing
project history.

Every generated project/quest row must retain recurrence ID, occurrence key,
source template ID/kind/version, and a deterministic generated request ID.
The caller request ID remains the recurrence receipt key and is never reused
as a generated workspace request ID.

## Recovery profile requirements

The M20 export/restore contract must be extended before owner execution. The
bundle manifest must version and checksum, in dependency order:

1. template roots and ordered child templates, including owner, IDs, versions,
   source provenance, and normalized payloads;
2. recurrences, including pinned template identity, target project/version,
   normalized civil schedule, state, and version;
3. occurrences, including original/effective dates, state, versions,
   generated IDs, and occurrence provenance;
4. recurrence receipts and append-only events, including normalized payloads,
   hashes, request IDs, and result identities.

Restore must reject a bundle that omits any of these rows, changes owner or
request provenance, changes a source-template version, or contains duplicate
active effective dates. It must compare restored rows and versions exactly on
replay; it must never backfill missing recurrence rows from generated
projects/quests or infer skipped/rescheduled history from mutable workspace
columns. Existing non-empty rows must be equal or the restore fails before a
write. The migration ledger and public table inventory are checked before any
row comparison.

## Synthetic acceptance cases for the next implementation slice

These cases are the minimum disposable gate once the predecessor and recovery
profile exist:

| Case | Required assertion |
| --- | --- |
| Template pin | A recurrence stores the exact owner/template ID and version; changing the template later does not change the pin. A missing or foreign pinned template fails closed. |
| Project occurrence | One project-template occurrence creates one project and ordered quests in one transaction, with source-template and occurrence provenance on every row. |
| Standalone quest | A quest-template occurrence with no target project creates one standalone quest and one recurrence event; no project is invented. |
| Duplicate/lost response | Repeating the same request after a simulated lost response returns the original receipt and IDs. A different payload under that request ID is mutation-free `request_reuse_conflict`. |
| Skip | A reviewed pending occurrence becomes `skipped`, keeps its original key/date and append-only skip event, and no generated row is created. Replaying the exact request returns the original receipt. |
| Reschedule | A reviewed pending or materialized occurrence changes only effective dates and versioned provenance; original date/key remain unchanged. A duplicate effective date fails atomically with no event or row mutation. |
| Active-run fence | Rescheduling a materialized quest while a queued, running, awaiting-approval, or pending-review run exists returns `active_run`; quest version, occurrence, receipt, and event remain unchanged. |
| Recovery round trip | Export then restore in a clean disposable database preserves template, recurrence, occurrence, receipt, event, generated-row IDs, versions, dates, states, and hashes byte-for-byte under canonical JSON. |

The implementation may proceed only after these cases run against the actual
preceding template migrations and the M20 recovery profile. Until then, this
document is the handoff and the open blocker is the missing predecessor
schema/recovery capability, not a scheduler implementation gap.
