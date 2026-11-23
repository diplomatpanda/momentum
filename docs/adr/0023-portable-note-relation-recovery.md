# ADR 0023: Portable note-relation recovery bridge

## Status

Accepted for the M20/M23 recovery slice; implemented on the isolated
`m23-relations-contract` branch. No production restore, vault read, live asset
root, or real migration is part of this implementation.

## Context

M23's canonical `note_relations` row is an authored occurrence, not a
recomputed link. It retains the source snapshot, exact raw target and anchor
text, resolver outcome, and a stable row identity even when a target is
renamed, archived, ambiguous, or later retired. The held M23 implementation
also canonicalizes source checksums to lowercase before comparing or storing
them (`e0aa474`).

M20 bundles already carry stable JSONL envelopes, per-record checksums,
dependency order, and optional M13 grouping fields from the `0019` bridge.
Note relations depend only on canonical content items, so they must extend
that bundle without changing grouping, media ordering, or the behavior of
older bundles.

## Decision

### 1. Version and compatibility boundary

Relation-bearing bundles use the next portable record contract version (v3).
The existing v2 validator remains valid for bundles without `note_relation`
records, including v2 bundles that contain `parentQuestId` and `milestoneId`
from `0019_quest_grouping`.

The compatibility matrix is:

| Bundle | Target migrations | Result |
| --- | --- | --- |
| v2, with or without `0019` grouping | Existing accepted target | Existing M20 behavior |
| v3, no `note_relation` records | v3-capable target | Same grouping/media behavior; no relation work |
| v3 with relations | v3-capable target with `0019` present, `0020_note_relations` absent | Reject during schema preflight, before DB rows or media bytes |
| v3 with relations | v3-capable target with `0019` and `0020_note_relations` present | Restore and replay relation rows |
| v3 with relations | v3-capable target with `0020_note_relations` present, `0019` absent | Reject only if the bundle contains grouped quest fields; otherwise grouping remains absent |

`0019` is therefore orthogonal: a grouped bundle does not imply relations,
and a relation bundle does not erase or rewrite grouping fields. The exact
migration inventory is checked before any restore transaction or asset
provisioning, as in ADR 0016 and the reviewed grouping restore.

The new `note_relation` record type is appended after the existing record
types in v3. Within that type, records are ordered by canonical authored
occurrence: source item ID, numeric `line:<line>:<column>` locator, then
durable relation ID. This reuses the vault dry-run/preflight line and column
semantics, avoiding lexical drift such as `line:10` preceding `line:2`.
Malformed locators sort after valid locators and use their literal locator as a
deterministic fallback before the durable ID tie-breaker. All source and
target content items are already available, while v2 record order remains
byte-compatible.

### 2. Canonical exported record

Each relation is one JSONL envelope whose `id` must equal `record.id`:

```json
{
  "type": "note_relation",
  "id": "stable-relation-uuid",
  "record": {
    "requestId": "stable-request-uuid",
    "callerId": "stable-caller-id",
    "importId": "batch-or-null",
    "sourceItemId": "canonical-content-item-uuid",
    "sourceVersion": 3,
    "sourceChecksum": "lowercase-sha256",
    "occurrenceLocator": "line:4:2",
    "rawTarget": "Target note",
    "rawFragment": "Garden",
    "rawLabel": "read this",
    "relationType": "link",
    "targetItemId": "canonical-content-item-uuid-or-null",
    "targetStatus": "resolved",
    "anchorStatus": "resolved",
    "targetCandidateIds": [],
    "relationStatus": "active",
    "retiredAt": null,
    "createdAt": "2026-01-01T00:00:00.000Z",
    "updatedAt": "2026-01-01T00:00:00.000Z",
    "version": 1
  },
  "recordSha256": "sha256-of-type-id-record"
}
```

The portable identity is the relation `id`. `callerId` remains the stable
owner-scoped conflict key used by the DAL, and `requestId` remains the
idempotency/request identity; neither may be regenerated during restore.
`ownerKey` is not portable because the bundle owner is already fixed to the
local owner by the M20 manifest and restore attestation.

The allowlist preserves, without resolver normalization:

- source item ID, version, and checksum (case-insensitive hexadecimal input,
  lowercased only in the canonical database projection);
- occurrence locator and exact `rawTarget`, `rawFragment`, and `rawLabel`;
- `link` versus `embed` relation type;
- resolved target ID, or a null target with ordered candidate IDs;
- explicit `resolved`, `ambiguous`, or `unresolved` target state;
- explicit `none`, `resolved`, `ambiguous`, or `missing` anchor state;
- active/retired lifecycle, retirement timestamp, creation/update timestamps,
  and version.

No filesystem path, vault alias, inferred target, target URL, or current body
replacement is exported. A stale source checksum is valid historical state;
restore preserves it so M23 can continue to report source drift.

### 3. Validation and canonical equality

The v3 validator must apply the existing M20 envelope/checksum rules and also
reject before planning when any of these fail:

- source, resolved target, and every candidate are canonical content-item IDs
  in the same local owner; missing IDs and cross-owner IDs are invalid;
- source version and relation version are positive integers, and checksums are
  exactly 64 hexadecimal characters; comparison lowercases only the source
  checksum and never changes raw relation text;
- occurrence locator and raw target are nonempty bounded strings; raw fragment
  and raw label retain their exact null/string values;
- relation and anchor enum values are allowlisted;
- resolved status has a target ID; ambiguous/unresolved status has no target
  ID; candidate IDs are unique, bounded to the M23 limit, and retain array
  order;
- anchor `none` has a null fragment, while other anchor states have a
  fragment; active rows have no retirement timestamp and retired rows have
  one;
- `retiredAt`, `createdAt`, and `updatedAt` are canonical UTC timestamps.

Validation must not resolve links again, sort candidates, lower-case raw
text, or discard ambiguous/retired rows. It may canonicalize the checksum
projection to lowercase for comparison, matching the held M23 DAL behavior.

### 4. Restore and replay semantics

Relations are inserted after content items and before the restore reports
success. A first restore inserts the stable ID and all allowlisted fields.
An equal replay returns the existing row without changing its ID, request or
caller identity, raw fields, candidate order, lifecycle, timestamps, or
version. Database comparison normalizes only database representation details:
UTC timestamp formatting (including PostgreSQL timestamp text and the
six-digit microsecond `...Z` projection used by the bundle), nullable values,
UUID casing, and the lowercase checksum. It must not normalize array order or
relation text.

Any mismatch at the same relation ID, owner-scoped caller ID, or unique
request ID is a pre-transaction conflict. This includes changing only the
raw anchor, candidate order, target state, retirement state, or version.
Retired rows replay as retired; restore does not silently reactivate them.
There is no inferred merge between two relation IDs that happen to describe
the same target occurrence.

### 5. Proof required before implementation expands

The implementation slice must add a deterministic, database-free fixture
containing grouped quests, media, one resolved heading link, one ambiguous
link with two candidates, one unresolved link, and one retired relation. The
offline codec proof must export twice with a fixed generation time and assert
byte-identical relation records, preserved raw fields, candidate ordering,
grouping fields, media references, and per-record checksums.

The disposable proof must additionally show:

1. a v3 grouped/media/relation bundle is rejected on a target with `0019` but
   without `0020` before any relation rows, attachment rows, or asset bytes;
2. first restore and exact replay preserve every relation projection,
   including lowercase checksum equality, a retired timestamp, and a retired
   relation whose historical source version/checksum differs from the current
   note body;
3. a changed raw field, candidate order, lifecycle, or version fails closed
   with no new visible reference; and
4. a v2 `0019` grouped/media bundle remains accepted by the existing path and
   does not require the note-relation migration.

No production restore, vault read, live asset root, or real migration is part
of this bridge contract.

## Consequences

M23 recovery is lossless for authored relation evidence and safe for later
resolver review, while old M20 bundles and the `0019` grouping bridge remain
compatible. The v3 boundary makes the new record type explicit and prevents
an older validator from silently dropping relationships. A future collection
or memory recovery extension must add its own canonical record and equality
rules rather than overloading `note_relation`.
