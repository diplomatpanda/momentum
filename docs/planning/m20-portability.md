# M20 — Portable export and recovery

## Outcome

The owner can inspect a readable workspace export, restore a bounded pilot into
a clean Momentum database, and prove recovery before any broad migration. This
is a product export and restore contract. It is separate from the existing
operational PostgreSQL backup drill documented in the [M1 closeout](../m1-closeout.md). `pg_dump` and `pg_restore` remain the recovery
path for the complete database, schema, and operations data.

## Work packages

1. **M20-01, first PR, export contract.** Define a versioned UTF-8 JSONL bundle
   with a human-readable manifest. Export canonical Library items, tags,
   archive state, projects, milestones, checkpoints, quests, source links, and
   project events in deterministic order. Include source provenance, accepted
   artifact text and checksum, its owning attempt, companion identity and human
   review decision. Add attachment files addressed by checksum and a manifest
   mapping them to source records. Preserve stable IDs, versions,
   original source fields, and timestamps. Include schema version, record
   counts, and per-record checksums. Omit secrets, runner tokens, native
   sessions, machine paths, and private operational settings. The first PR
   exports a synthetic fixture and validates the manifest without touching a
   live database.
2. **M20-02, pilot restore.** Add a dry-run validator and an idempotent restore
   into a clean disposable database. Reject unknown schema versions, duplicate
   canonical IDs with different checksums, broken references, and incomplete
   bundles, escaping paths and missing attachment bytes before writes. Preserve
   unresolved vault references explicitly recorded in the source manifest.
   Restore in dependency order and report counts,
   conflicts, skipped records, and checksums. An interrupted restore must leave
   no partial pilot or resume from a recorded batch boundary.
3. **M20-03, recovery proof and migration gate.** Restore one representative
   synthetic project with quests, a shared Library item, a binary attachment
   and an accepted draft. Repeat on the accepted M26 pilot in an isolated
   destination. Open a restored quest, follow its source, open the attachment
   and verify the accepted artifact against its checksum. Record aggregate
   results before M26 broadens import. Keep raw recovery bundles private.

### Synthetic recovery checkpoint

The exact `306c944` release passed a clean-database restore and equal replay of
the synthetic v3 bundle with quest grouping, note relations and private media.
Chromium at 393px and 1440px opened the restored quest, followed the original
Library source, downloaded its attachment and displayed the accepted draft.
The attachment bytes and draft body matched their stored checksums. The
restored history labels unavailable capability records as “Not recorded”.
The accepted M26 pilot needs its own isolated recovery proof.
[Portable recovery check](../../tests/m20-recovery-browser.test.mjs)

### Owner-selected project export release

Momentum PR #130 adds the owner-selected project export command in the
non-root Docker `owner-export` target. Private Unraid runs
`afc775edb30bf2fa4551330d54130c71dbe587d3`, pinned by server_manager PR #60.
The command reads one explicitly selected project and its supported canonical
records, validates the bundle and publishes it as a new private directory.

- **Fixture.** The packaged command exported one synthetic project, source
  note and PNG, refused to replace the existing bundle and passed restore dry
  run. A separate clean-database round trip verified stable IDs, source
  navigation, exact replay, the attachment bytes and the accepted artifact.
- **Integrated.** Both application verification commands passed with
  474 browser, 82 storage and 31 worker
  checks. The exact default web image booted in an isolated container.
- **Live.** All seven services reported healthy. The release and packaged
  script checksums matched. The previous release remained available, both
  operational restore drills passed, and read-only LAN browser checks
  passed at 393px and 1440px.

The [owner export contract](../adr/0024-owner-selected-project-export.md)
defines the supported graph and data that requires a later profile.
Selected-note gallery editing and versioned export are live through M24.
The imported gallery v2 profile also restores ordered occurrences, source
provenance, and placeholders for missing and ambiguous embeds.
Recovery for individual attachment records linked to multiple notes or
agent artifacts remains an M20 follow-up.

M13 adds [owner-selected recurrence recovery](m13-02-recurrence-recovery-schema-gate.md)
for a series and its supported canonical records. The clean restore proof
covers both project and quest series, including history before a series edit.

### Selected recovery candidate

The [selected recovery ADR](../adr/0030-selected-recovery-bundle.md) defines
the versioned bundle for shipped workspace families. A private selection can
name projects, Library items, people, collections, recurrence series, weekly
lists, and reviewed history. The same blob can belong to several preserved
attachment records. The bundle stores its bytes once and keeps each record's
ID and canonical source.

In the non-root `owner-export` image, pass `DATABASE_URL` in the environment and
use absolute paths in the container. Keep the selection, export destination,
and asset store private, with only the export destination writable.

```sh
node scripts/m20-export.mjs --selection "$SELECTION" --export-root "$EXPORTS" --out "$BUNDLE" --asset-root "$ASSETS"
node scripts/m20-restore.mjs --dry-run --bundle "$BUNDLE"
```

Run `m20-restore.mjs --restore-disposable --bundle "$BUNDLE"` through the
`restore-fixture` image on an isolated network with a disposable PostgreSQL
service. Set `TEST_DATABASE_URL` to its empty `fixture` administration database.
The CLI creates and closes a generated test database. Supplying a private
`--asset-root` makes it possible to check the restored bytes independently.

The packaged disposable rehearsal passed export, offline validation, and
restore with matching record digests and attachment bytes. The PostgreSQL
rehearsal also recovered the accepted synthetic import batch and rechecked
its original apply receipt against the restored ledger and attachment.

### Vault pilot release gate

The [scoped preview command](../../scripts/vault/README.md) records the exact
private manifest checksum for owner review. It can account for excluded or
unresolved references without applying them. Scope approval is required for
the manifest and its source hashes. A general vault snapshot or a source
selection alone carries no write authority.

The live ledger migration `0026` accepts the checked-in synthetic source
kind. The canonical writer and rollback still validate that fixture's
identity. The proposed real scope schema `0037` remains under
`held-migrations/`. The writer must first bind the reviewed snapshot and
manifest to ledger admission and use the canonical workspace writers,
immutable receipts, and rollback fences. Verify that path against a
real-vault-shaped fixture with projects, quest and note links, a managed
attachment, and later edits that survive rollback. Then rehearse the exact
approved pilot, restore its accepted bundle, and check the result in the
browser. M20 remains open through that proof.

## Interfaces and acceptance

The export command is read-only and writes only the selected bundle. Restore
does not invoke workers, agents, providers, or external actions. A text editor
can read the manifest and JSONL records. Two exports of the same fixture are
byte-stable apart from an explicitly excluded generation field. Round-trip
restore preserves IDs, source links, archive state, event order, and checksums.
The pilot passes after a forced interruption and retry. A PostgreSQL backup
test remains separately labeled as operational recovery and is not accepted as
proof that the readable export can restore.

## Dependencies

M20-01 can start with the shipped canonical records. Add M24's asset contract and
M26's import provenance as they become available. Include the M23 note links,
memories and collections, M24 gallery order and captions, and M25 people and
interaction history for batches that use them. Include parent, prerequisite and
milestone links if M13 has shipped. M20-02 can exercise the synthetic fixture
before the vault pilot. M20-03 uses the accepted pilot before M26-04 expands.
Future relationships must extend the export, restore and round-trip fixture
together.
