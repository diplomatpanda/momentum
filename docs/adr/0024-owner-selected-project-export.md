# ADR 0024: Owner-selected project export contract

## Status

Proposed design; this change set implements the read/projection and bounded
owner-selected publish/CLI stages on top of the existing restore boundary. It
does not add a migration, route, vault reader, provider call, or live-data
rehearsal, and the disposable restore implementation remains unchanged.

## Implemented bounded slice

`m20-project-export-read.mjs` reads one explicitly selected local project
inside a PostgreSQL `REPEATABLE READ, READ ONLY` transaction. It follows the
approved project, Library/content, quest-run, artifact, attachment metadata,
and note-relation edges; rejects reachable unsupported preview/Discover,
suggestion, enrichment, and People-source rows with typed errors; checks
project/quest/prerequisite closure and cycles; and projects deterministic
current-v3 rows. It reuses the existing v3 record maker, canonical JSON,
manifest order/counts, per-record digests, and pure row validator. The module
does not publish output or wire a command, and it requires an explicit
`generatedAt` so the projection itself is deterministic.

The exact next slice is the owner-selected command boundary: read and verify
the declared published asset root and `content_asset_blobs` ledger, stage and
validate complete JSONL/manifest/bytes under the filesystem containment rules,
then perform no-replace atomic publication and emit selection evidence outside
the bundle. **Implemented below for synthetic projections only.** The next
proof must exercise this boundary from a disposable source database with
separate source/destination asset roots, then exercise restore and
browser/source navigation.

The publish helper uses a fixed `/usr/bin/python3` ctypes wrapper around
glibc `renameat2(RENAME_NOREPLACE)` on Linux, with private mode/ownership
checks and sanitized fixed exit codes. Windows and other hosts fail closed
until an equivalent no-replace primitive plus private ACL proof is reviewed.

## Current implementation boundary

The local Gitea-tracking `main` source was verified at
`c0e0324d6a9e3d95d7bbe22833a54581a6e210d2`. At that revision,
`scripts/m20-export.mjs` retains its fixture CLI and now routes explicit
`--project`, `--export-root`, `--out`, and `--asset-root` arguments through the
bounded project publish helper. The database-backed path is exercised only by
disposable synthetic source/destination fixtures in
`tests/m20-owner-project-recovery.test.mjs`; no real data is used. The existing
v3 JSONL envelope,
manifest, canonical JSON, checksum validation, attachment containment checks,
and atomic disposable restore are the implementation seams for the next
restore-proof slice. The current fixture attestation lives in
`tests/m20-export.test.mjs` and `tests/m20-restore.test.mjs`; it does not prove
owner-selected database export yet. The existing fixture CLI behavior remains
unchanged: without note relations it auto-emits schema v2 with `RECORD_ORDER`;
with note relations it emits schema v3 with `NOTE_RELATION_RECORD_ORDER`.

## Decision

Add an owner-selected project export as a read-only producer of the current
M20 v3 bundle, without changing its manifest fields, record order, or record
kinds. The owner must provide both a canonical `projectId` and an explicit
destination directory. The exporter takes one PostgreSQL `REPEATABLE READ
READ ONLY` snapshot, computes the reachable canonical graph, emits only the
currently supported v3 records and checksum-addressed bytes, validates the
complete staged bundle, and atomically publishes it to the requested new
destination. It never writes the source database, invokes a worker or
provider, reads a vault, or performs an external action.

The bundle remains exactly the existing v3 contract: UTF-8 JSONL, the current
manifest fields, current v3 `recordOrder`, current record kinds, per-record
SHA-256 over canonical JSON, manifest record counts/order, independent
`recordsSha256`, and existing attachment-byte validation. Project selection
is recorded only in command/result evidence outside the bundle; no `selection`
field, profile field, or order drift is introduced. No generic table-to-JSON
fallback is permitted. A future family needs an explicit future schema/profile
with its own record kinds, field allowlists, dependency position, reference
rules, declared loss policy, and round-trip proof before it can appear in an
export.

The v3 owner-selected reader accepts the known 0022 and 0023 source
profiles. On 0023 it checks reachable project and quest template provenance
and application receipts in the same read-only snapshot. A selected graph
with that state waits for the lossless template profile before export.
Unrelated template definitions and applications are outside the selected
graph.

## Explicit selection and snapshot

The first command shape is conceptually:

```text
node scripts/m20-export.mjs --project <project-uuid> \
  --export-root <existing-export-root> --out <new-directory> \
  --asset-root <absolute-private-published-root>
```

`--export-root` must already exist as a private regular directory with no
symlink or junction in its ancestry. `--out` must resolve inside that root,
must name a new destination, and must have an existing regular immediate
parent inside that root; the final destination may not already exist. The
command rejects a missing or malformed project ID, an implicit destination,
path escapes, symlink/junction/hardlink ancestors, and an output root or
parent that cannot be validated. `--asset-root` must be an explicit absolute
private published root, also pre-existing with symlink/junction ancestry
rejected; no environment-variable or database-path fallback is allowed.

The source transaction captures one UTC `generatedAt`/snapshot timestamp and
uses that same value for the existing manifest; tests may inject a fixed
timestamp. All owner checks and graph queries run inside that same snapshot.
The exporter does not query rows after the transaction closes. The bundle
manifest remains within the current v3 field allowlist: project selection is
not added to it.

The command result (stdout or a caller-owned evidence record outside the
bundle) may report the selected project ID, explicit destination, schema
version, record counts, and final `recordsSha256`. Tests bind that result to
the project root and destination they requested; no selection attestation is
written into the bundle itself.

The selected project may be active, paused, done, or archived. Its canonical
state and versions are preserved; selection is not a command to resume,
restore, or mutate anything.

### One-shot container target

The reviewed one-shot image is the separate `owner-export` Docker target; the
default image target remains the web runtime. Build and invoke it with the
same bounded flags:

```text
docker build --target owner-export -t momentum-owner-export .
docker run --rm --network <private-database-network> \
  -e DATABASE_URL=<private-postgres-url> \
  -v <private-export-root>:/var/lib/momentum/export-root \
  -v <private-asset-root>:/var/lib/momentum/asset-root \
  momentum-owner-export \
  --project <project-uuid> \
  --export-root /var/lib/momentum/export-root \
  --out /var/lib/momentum/export-root/<new-directory> \
  --asset-root /var/lib/momentum/asset-root
```

The target runs as the non-root `node` user and contains only the Python 3
standard-library `ctypes` prerequisite plus the existing no-replace helper;
it has no web command or published port. The database URL must reach only the
private PostgreSQL network, and both mounted roots must be pre-existing,
private directories owned by the container user (UID 1000 by default). The
CLI validates Linux, `/usr/bin/python3`, `ctypes`, the helper, all directory
containment, and the new output target before opening `DATABASE_URL` or
creating staging files. Unsupported hosts fail closed.

For disposable or local runs, provide `DATABASE_URL` from an ephemeral shell
environment or an untracked, owner-readable `--env-file` outside the
repository; do not bake credentials into the image, Dockerfile, Compose
configuration, or exported bundle. The CLI has no credential fallback and
does not write the URL to output. Remove the temporary env file after the run.

## Reachable canonical graph

The exporter starts with the selected owner-scoped project and follows only
these typed edges:

| Family | Reachability and exported content |
| --- | --- |
| Project graph | The project, its milestones, quests, active and removed prerequisite rows whose endpoints are included, project events, and grouped parent/milestone fields. Parent cycles, missing endpoints, cross-project endpoints, and duplicate links fail before output. |
| Library | `project_library_items` and `quest_library_items` links, then each canonical `content_item` once. A quest source item is also a reachability edge. Archived items remain exportable when linked; unrelated Library rows do not enter the bundle. |
| Source previews and Discover | Not supported by the current v3 record kinds. If a reachable content item has a `library_item_previews`, `library_discover_decisions`, `discover_relevance_decisions`, or `library_suggestions` row, export fails before staging; it does not claim those rows round-trip. |
| Runs and review | Current v3 supports only terminal, quest-targeted attempts with their ordered allowlisted events, review decisions, immutable artifacts, and server-derived provenance. A reachable library-enrichment attempt, active/queued attempt, unknown run kind, unsupported event, or unsupported artifact state fails before staging. A provenance source not already in the closure is added only as a canonical content-item edge and must pass the same owner/version/checksum checks. |
| Companions/templates | A companion row is included only when referenced by a supported reachable attempt and only with the exact current v3 companion fields. Grants, template/other state not represented by that record, provider keys, native sessions, execution keys, runner state, and machine settings make the reachable export unsupported and fail closed. |
| Binary media | Attachment metadata for reachable content items or artifacts, plus each referenced published blob exactly once by lowercase SHA-256. Bytes are read from the approved asset root, never from `stagingName`; missing, changed, unpublished, or duplicated-conflicting bytes fail closed. |
| Note relations | v3 `note_relation` rows whose source is reachable. Target and candidate IDs must resolve within the exported content closure (or be the contract's explicit null/unresolved form); raw target/anchor text, candidate order, lifecycle, and historical source version/checksum are preserved. |
| People and identity | Not supported by the current v3 record kinds. If a reachable content item is a `person_field_sources` source, or a reachable identity row points into the closure, export fails before staging; it does not claim People state round-trips. |

The closure is canonical, not a SQL dump. Weekly shortlist rows, grants,
heartbeats, workstation/queue tables, raw assistant requests, provider
configuration, and unrelated enrichment/discover rows are intentionally
outside the graph. Their absence is not a lossy filter when they are
unreachable product state. If a reachable row belongs to an unsupported
family, the export rejects the whole request rather than silently omitting it;
the bundle is never described as a round-trip of that omitted family.

## Record order, identity, and version

The project export reuses the existing v3 envelope and exact v3 record order;
it does not add project-only record kinds or reorder existing families. The
manifest must use this exact order, including a zero-count `note_relation`
family when the selected closure has no relations:

```text
project
content_item
milestone
quest
quest_prerequisite
source_link
project_event
companion
attempt
run_event
artifact
attachment
note_relation
```

The current v3 record kinds and exact manifest fields remain unchanged. Within
a type, sort by canonical owner-independent keys: project/target IDs, then authored position
or sequence where meaningful, then stable row ID. Quest parents precede their
children; run events sort by run ID and sequence; project events sort by
project ID, UTC creation timestamp, and ID; note relations retain the v3
source/line/column/ID order. Arrays such as tags, specialties, candidate IDs,
and contact channels retain their authored order unless their existing domain
contract says they are normalized. Unsupported families are not represented by
placeholder record kinds.

Every record preserves its stable ID, request ID where present, exact version,
timestamps, archive/lifecycle fields, and source checksums. UUID casing and
UTC timestamp rendering follow the existing validator only; no IDs are
regenerated and no versions are renumbered. A record envelope ID must equal
its record ID, and its checksum covers the exact canonical record.

## Owner, reference, and unsupported-row rules

Every selected base row must be `owner_key = 'local'`; joins without an owner
column are admitted only through owner-checked parent rows. A reference to a
missing, archived-incompatible, cross-owner, cross-project, duplicate, or
wrong-kind row is an error before staging. A source checksum is compared to
the server-derived body checksum at the snapshot. Artifact provenance and
note-relation historical checksums are preserved as evidence, but their
referenced IDs must still be present in the allowed closure.

The first implementation supports only the current project graph,
canonical Library/content, published M24 media, terminal quest-targeted M21
review/artifact history, and current v3 M23 note relations. A source schema
must have the exact applied migration inventory through the current supported
`0027_portfolio` revision. The v3 path still rejects reachable People,
preview/Discover, review-collection, synthetic-import, and nondefault
Portfolio fields, events, quest history, or receipts; default Portfolio
columns on an otherwise compatible project remain usable. A malformed
Portfolio receipt blocks export because its affected records cannot be
determined. The v3 media contract accepts version-one attachments. Caption or
order edits increment the version and require an expanded recovery profile.
Any family outside the exact v3 record kinds aborts the export.
The exporter fails closed before creating a partial bundle for an unknown
manifest/schema version, unknown record type, unknown nested field,
future/unsupported run kind, unsupported event/artifact kind, malformed
provenance, unsupported migration-dependent family, active-only operational
row required by a reachable record, or any unsupported referenced kind. It
does not claim to export arbitrary JSONB or all tables.

Forbidden output includes secrets, credentials, bearer headers, native
session IDs, execution keys, provider prompts/configuration, machine paths,
staging names, absolute source paths, database URLs, and operator-only
settings. Logs contain only the selected project ID, aggregate counts,
contract/schema identifiers, and checksums; never source bodies, notes,
artifact text, contact values, attachment paths, or credentials.

### Planned full-coverage profiles

People, previews/Discover, suggestions, and template/other state remain
planned coverage, not silently omitted coverage. A future schema/profile must
declare each family's exact records and the loss policy before enabling it:

| Future family | Required support | If not supported |
| --- | --- | --- |
| People/identity | Add exact person, alias, field-source, version, merge-candidate, and decision records with owner/reference checks and authored evidence. | The current project export rejects reachable People rows; no identity round-trip claim is made. |
| Previews/Discover | Add exact preview, Discover decision, relevance decision, and suggestion records with bounded text/checksum fields and source-item references. | The current export rejects reachable rows; preview excerpts, decisions, relevance state, and suggestion history are explicitly unavailable. |
| Template/other agent state | Add exact template/profile or other canonical records, excluding grants, credentials, provider sessions, and operational state. | The current export rejects reachable state not represented by `companion`; capability/template state is not claimed recoverable. |

The future profile may choose a documented intentional loss, but its manifest,
validator, restore plan, browser proof, and acceptance text must name that loss;
it must not call an omitted family lossless or round-trippable.

## Filesystem and atomic publication

The destination is created as a confined sibling staging directory under the
existing `--export-root` parent, with exclusive creation and mode `0700`.
Manifest, JSONL, and checksum-addressed bytes are written with exclusive
creation. Existing M20 containment checks reject path traversal, symlinks,
junctions, hardlinks, BOM/CRLF, invalid UTF-8, unlisted files, changed bytes,
and attachment metadata drift. The complete staged tree is validated with the
same v3 validator and then published by an atomic no-replace directory
operation to the requested final destination. The implementation must use a
reviewed OS primitive that guarantees no replacement when the final path is
created concurrently; checking for absence followed by ordinary `rename` is
not sufficient. If the host cannot provide a no-replace atomic publish, the
export fails closed and leaves the sibling stage unpublished. Any validation
or read failure removes only the private staging directory and leaves the
source database and pre-existing destinations unchanged.

The published asset root is an explicit absolute exporter input (for example,
`--asset-root <absolute-private-published-root>`), never an implicit fallback
from environment or a database path. It must be a pre-existing private regular
directory with no symlink/junction ancestry. For every reachable attachment,
the source transaction must read a `content_asset_blobs` ledger row owned by
`local` with `state = 'published'`, lowercase checksum, and byte size, then
bind it to the M24 path `<asset-root>/<checksum[0:2]>/<checksum>`. The source
byte must be a regular single-link file (`nlink = 1`); its actual SHA-256 and
byte length must equal both the ledger and every attachment row that names
that checksum. Repeated references to one checksum must agree on byte size and
immutable media metadata; conflicting same-checksum metadata, missing files,
unpublished rows, checksum/size drift, symlinks, junctions, or hardlinks fail
before staging. The destination bundle contains one verified
checksum-addressed byte file per checksum and never exposes the source root or
staging name.

The disposable restore target is a separate database and separate declared
destination asset root. For this first proof its migration inventory must
match the exact `0022_relevance_suggestions` capability set expected by the
current restore boundary: core migrations through `0017_weekly_shortlist`,
`0018_movement_assistant`, `0019_quest_grouping`, `0020_note_relations`,
`0021_people_identity`, and `0022_relevance_suggestions`, with the exact
public-table attestation. A target with a different migration set is rejected
before rows or asset bytes are written.

## Separate fixture proofs and exact counts

The existing fixture CLI's auto-v2/no-relations and v3/relation-present
behavior is preserved and tested unchanged. The new owner-project path has a
separate proof for each state and always forces current v3 order, even when
`note_relation` is zero:

| Proof | project | content_item | milestone | quest | quest_prerequisite | source_link | project_event | companion | attempt | run_event | artifact | attachment | note_relation | unique blobs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| No relations | 1 | 1 | 1 | 2 | 1 | 2 | 2 | 1 | 2 | 2 | 2 | 1 | 0 | 1 |
| Relations present | 1 | 4 | 1 | 2 | 1 | 2 | 2 | 1 | 2 | 2 | 2 | 3 | 4 | 2 |

For each successful proof, the source snapshot counts and bundle manifest
counts equal the row in this table; the separate clean destination has all
record/blob counts at zero before restore and exactly those counts after
restore. For each rejection fixture, `rejected = 1`, the source counts remain
unchanged, and a fresh destination's before/after record counts, published
blob-ledger counts, and destination asset-file counts are byte-for-byte
unchanged (all zero). The no-relations proof asserts v3
`note_relation: 0`; the relation proof asserts v3 `note_relation: 4` and the
existing relation order. These counts are evidence outside the bundle, not
new manifest fields.

## First implementation proof

The first implementation must remain offline from production and use distinct
disposable source and destination PostgreSQL databases plus distinct declared
source and destination asset roots. It must:

1. seed one project with a milestone, parent/child quests, a prerequisite,
   one shared Library item, an M24 attachment, a terminal reviewed run, an
   accepted artifact, artifact provenance, and any supported v3 note relation;
   use a separately seeded negative fixture for reachable People, preview,
   Discover, suggestion, enrichment, or unsupported template state;
2. export that selected project through the database-backed path into a real
   generated v3 bundle, validate it, and assert deterministic records,
   the unchanged v3 manifest/order/kinds, command-result project/destination
   evidence, versions, graph order, provenance and attachment bytes;
3. restore the bundle into a different clean disposable database with a
   separate declared destination asset root using the exact 0022 capability
   set and existing atomic restore boundary, then assert IDs, links, archive
   state, versions, bytes, source navigation and accepted artifact checksums;
4. exercise duplicate-ID, missing/partial-record, unknown schema/record,
   cross-owner/cross-project, traversal/symlink/hardlink, changed-byte,
   unsupported-run-kind, malformed-provenance, unlisted-file, and each
   reachable unsupported-family fixture; every failure must occur before
   output publication or restore writes and leave the separate destination
   row counts, blob-ledger counts, and asset-byte counts unchanged; and
5. run a browser proof against the restored disposable app: open the project,
   open a quest, follow its canonical Library source, open/download the
   attachment, and inspect the accepted artifact. The proof records viewport
   coverage and no horizontal overflow without exposing personal text in
   logs.

No provider, Unraid host, production database, live asset root, or vault is
used. The accepted M26 pilot verification remains a separate later gate; this
design does not silently accept or rehearse that pilot. M26 pilot acceptance
is gated on the expanded People, preview/Discover, suggestion, template, and
other schema classes used by the selected pilot; those classes need their
future profile and round-trip proof before the pilot can claim recovery.

## Consequences and next task

This contract makes owner-selected export useful for one project while
preserving the currently supported canonical IDs, provenance, media bytes,
quest history, and artifact evidence. It also makes omission visible:
unsupported reachable People, preview/Discover, suggestion, template, or
other state blocks the export instead of producing a bundle that appears
restorable.

The next implementation task is the remaining disposable acceptance proof:
browser/source navigation, the full hostile rejection matrix, and explicit
before/after destination byte/row evidence. It must not add a generic
serializer, a live-export default, a provider integration, or the M26 pilot
acceptance proof.
