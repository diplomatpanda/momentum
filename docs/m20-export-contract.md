# M20-01 portable export contract

M20-01 defines a read-only, product-level export. It is not a PostgreSQL
backup and does not restore data. The bounded first slice exports a synthetic
fixture without opening a database.

## Bundle

```text
manifest.json
records.jsonl
attachments/<sha256>
```

All text is UTF-8 without a BOM and uses LF (`0x0a`) line endings. `manifest.json`
is human-readable. `records.jsonl` contains one canonical compact JSON object
per line and ends with exactly one LF after each record. Canonical JSON sorts
object keys lexicographically, preserves array order and string contents, and
rejects undefined and non-finite values.

The M20-01 manifest used `schemaVersion: 1`. The M20-02 extension uses
`schemaVersion: 2` with `format: "momentum-portable-export"` and
`owner: "local"`. It records the exact record order, per-type counts, the
SHA-256 of the raw `records.jsonl` bytes, and attachment metadata. `generatedAt`
is the only field excluded when comparing two deterministic fixture manifests.

The M23 recovery extension uses `schemaVersion: 3` and appends
`note_relation` after the existing record types. v2 bundles remain valid,
including bundles carrying the `0019` quest grouping fields. Relation-bearing
v3 bundles require a validator that understands the `0020_note_relations`
schema gate.

Each JSONL record has the following envelope:

```json
{"type":"project","id":"stable-id","record":{},"recordSha256":"sha256"}
```

`recordSha256` is SHA-256 over canonical JSON of `{type,id,record}` (without
the checksum field). Records are ordered by dependency: project, content item,
milestone, quest, quest prerequisite, source link, project event, companion,
attempt, run event, artifact, attachment. Project events retain chronological order by project,
timestamp, and ID. Run events preserve sequence and canonical review evidence;
the M13 prerequisite record preserves active or removed relationship state.
For records carrying an inner `id`, the envelope ID must match it exactly.

The allowlist preserves stable IDs, request IDs, original content and source
fields, archive state/times, versions, checkpoints, project events, actual
project/quest source links, companion identity, attempt/revision relationships,
explicit `changes_requested` and `accepted` decisions, accepted artifact text
and checksum, and historical cited source versions. Unresolved source
references remain explicit in attempt scope. Runtime errors, tokens, native
sessions, machine paths, operator identity, grants, credentials, and private
provider settings are excluded; unknown nested scope/event properties fail
closed. Attempt predecessor chains must terminate at `null` without cycles, and
review revision pointers must target an exported attempt with the same target
and the correct predecessor.

Citation offsets use JavaScript/UTF-16 string offsets, matching the M21 run
provenance contract. Each citation's marker, offset, source index, source ID,
source version, and source checksum must all agree with the exported artifact
text and provenance source list. Unresolved source references have no invented
offsets or citation data.

Attachment paths are exactly `attachments/<lowercase-64-hex-sha256>`. The
validator pins `manifest.recordFile` to `records.jsonl`, resolves real paths
before every read, and rejects traversal, absolute paths, unsafe output
ancestors, separators, symlinks/junctions, hardlinks, unlisted files, size
mismatches, and raw-byte hash mismatches. Multiple source records may reference
one attachment checksum. Media-enabled synthetic records additionally carry
the M24 source key, normalized source-relative reference, source/detected media
types, byte size, gallery position and caption. Distinct source keys and
positions preserve intentional duplicate references while the manifest lists
one physical file per checksum.

### M23 note relation records

Schema v3 adds one `note_relation` envelope per canonical authored occurrence.
Its allowlist preserves stable relation, request and caller identities; source
item/version/checksum; occurrence locator; exact raw target, fragment and
label; link/embed type; resolved target or ordered candidate IDs; explicit
resolved/ambiguous/unresolved target state; anchor state; active/retired
state; retirement timestamp; timestamps; and version. Restore never
re-resolves, sorts candidates, rewrites raw text, or silently reactivates a
retired row. Ambiguous and unresolved rows retain null canonical targets and
their original candidate evidence.

Within the appended relation record type, canonical order is source item ID,
occurrence locator, then durable relation ID. This preserves authored reader
order and uses the ID only as a deterministic tie-breaker. Source checksums
accept case-insensitive hexadecimal input and compare in lowercase; raw target
and anchor strings remain byte-for-byte unchanged.

Grouping-enabled synthetic records add `parentQuestId` and `milestoneId` to
every quest record. The parent is emitted before its child, and both links are
validated against the same project before restore. Older bundles may omit both
fields and remain valid.

## Synthetic proof

Run:

```text
node scripts/m20-export.mjs --fixture --out <new-bundle-directory>
node --test tests/m20-export.test.mjs
```

The fixture includes a project checkpoint, milestone, two linked quests, one
shared Library source, ordered project events, a prior attempt with explicit
`changes_requested`, an accepted revision with citations, and one binary
attachment referenced twice. The test exports twice, compares canonical bytes,
validates checksums/references/timestamps/path safety, mutates representative
bytes, rejects duplicate keys/noncanonical JSON/BOM/CRLF, rejects symlinks and
hash changes, and proves no `DATABASE_URL` or live database is needed.

Use `node scripts/m20-export.mjs --fixture --media --out <new-bundle-directory>`
for the media-enabled synthetic gallery. It contains three ordered references
(JPEG, HEIC, and an intentional duplicate JPEG), captions and source refs, but
only two checksum-addressed byte files.

`createSyntheticGroupingFixture()` and
`exportSyntheticGroupingFixture()` exercise the optional quest grouping
projection without reading a live workspace.

### Movement Review profile

An owner-selected Movement Review export sets `profileVersion: 2` and uses
the `momentum.movement-review` profile group by selecting `reviewItemIds` or
`reviewSourceIds`. Its closure retains source checksums and authored
positions, action receipts, conversions, and review-only assistant turns. The
default v1 profile remains unchanged and does not silently claim review rows.
