# M26 — Migrate selected vault content in reversible batches

Begin M26-01 with the baseline pilot manifest. It exercises identity, task links, alias ambiguity and one attachment. Use the family decisions and synthetic scenarios to extend the checks before importing corresponding personal content. [Baseline pilot manifest](../vault-audit/pilot.json) · [M8 coverage matrix](../vault-audit/workflow-map.md) · [Synthetic scenarios](../vault-audit/scenarios.md)

After accepting a batch, the owner can resume its projects and find the original notes, links and attachments in Momentum. The verified source snapshot stays intact as recovery evidence. M8 supplies the family map, preservation rules and pilot manifest. Families with unresolved product requirements remain preserved and reviewable while native batches move.

The Library already preserves captured source material and can link one item to many projects and quests. A saved item's **Make quest** conversion has a unique source relationship. A project note with several checkbox tasks therefore needs separately identified task records linked back to the same note. [Canonical references](../adr/0004-canonical-library-references.md) · [Workspace linking](../../lib/db/workspace-library.ts)

## Work packages

1. **M26-01 · First PR — local dry run.** Read an owner-selected snapshot and mapping from [M8](m08-vault-discovery.md). Emit a private manifest with batch ID, source-relative identity, checksum, content family, proposed disposition, destination, relationships and unresolved entries. Assign stable source keys. Match explicit note or block IDs when available. Flag likely renames, duplicate aliases and changed unkeyed tasks. Let the owner review exclusions and mappings before any workspace write. Run the baseline twice and compare manifests.
2. **M26-02 · Import one representative batch.** Create an import ledger binding source keys to canonical IDs, recorded versions and batch decisions. Store exact source Markdown alongside mapped values. Copy supported attachment bytes into private managed storage, verify checksums, and retain original references and readable fallback text for unresolved embeds. Import records before resolving links. Record a pending batch and expected checksums before staging bytes in its private directory. Verify and atomically publish each file by checksum on the same volume. Commit its database references and applied ledger entry together. A retry reuses verified bytes and skips committed entries. Reconcile interrupted batches before cleanup. Reclaim a blob only after checking committed references and other pending batches under the same lock. Preserve unknown properties and query text as inert source material.
3. **M26-03 · Reconcile, accept and undo.** Compare expected and actual counts, broken references and checksums. Open the project, one quest and its source from Momentum. Record the accepted batch and switch day-to-day editing of its records to Momentum. A repeat dry run identifies changes for review. Rollback archives untouched batch-owned records and removes only batch-owned links that are still unchanged. List edited, shared or subsequently referenced records for individual review.
4. **M26-04 · Expand by family.** Rehearse pilot recovery in [M20](m20-portability.md) first. Run each family's acceptance check before switching its workflow. Count usable records, preserved originals and source-only workflows still needing review. Report unresolved items and exclusions separately. Give the owner a reconciled report and rollback point per batch.

## Dependencies

The baseline dry run uses synthetic data and can start independently. Build the import against M24's shared asset contract where attachments are included. Before switching a family, use M22 for the weekly shortlist, M23 for linked notes, memory and reviews, M24 for galleries, and M25 for people and follow-ups. Apply M12 or M13 checks when project continuity or advanced quest behavior is required. Use M20 before broadening real imports. Each dependency applies to the batches that use it.

## Exit evidence

A synthetic project with two tasks, a shared note, an ambiguous link and an embedded image imports twice with stable IDs and one copy of each source. The report identifies the ambiguity, and image bytes match the manifest. An interrupted apply resumes to the same result. A later user edit survives batch rollback, an unrelated Library item keeps its links, and the original vault files retain their checksums. Keep real manifests and source paths out of portable test evidence.

For broader batches, verify the relevant matrix cases and account for every included source and planned exclusion. An original kept for retrieval can satisfy preservation. A workflow can switch only after its native behavior passes.

## M26-02 ledger release evidence

Private Unraid release `e790290` applied `0026_synthetic_import_ledger`
through Momentum PR #119 and the exact source pin in server_manager PR #55.
The synthetic ledger binds batches, source entries, blob leases and operation
receipts. PostgreSQL rejects a receipt that points to another entry or
sequence, and prevents receipt updates and deletes.

Exact disposable verification passed 433 primary browser checks, 23
worker-backed browser checks, one queue check, two database-unavailable
browser checks, 60 storage checks and 31 worker checks. The previous image
passed a retained-schema rehearsal with a seeded synthetic batch, entry,
receipt and blob lease. Restore accepted the exact empty ledger schema and
rejected existing ledger state before publishing assets.

All seven live services passed health. Read-only browser smoke checked
existing workflows at 393px and 1440px over private HTTP and HTTPS. Backup
restore drills passed before and after the release.

This ledger release preceded the reviewed pilot writer. Owner acceptance is
required for each real migration batch.

## People mapping evidence

The separately versioned [synthetic People selection](../../tests/fixtures/m26-people-mapping-selection-v1.json)
covers identity, aliases, organization values, dated interactions and
explicit project and quest links. The mapper retains uncertain mentions as
unresolved and checks reviewed source evidence against the pinned dry-run
manifest. Run \`node --test tests/m26-people-mapping.test.mjs\` for the proof.
A real People batch still requires its own preview and decision.

## Accepted project and media pilots

The [vault operator guide](../../scripts/vault/README.md) describes exact
preview, approval, apply, reconciliation, acceptance and rollback commands.
The [recovery decision](../adr/m20-m26-reviewed-vault-pilot.md) defines the
separately versioned accepted-batch profile and its prior-format compatibility.

Momentum release `882b1f9` shipped the reviewed writer and accepted-batch
recovery through Momentum PR #146 and server_manager PR #68. Disposable
PostgreSQL 17 tests verified duplicate apply, exact restore replay, rollback
receipts and preservation of a later owner edit.

The owner accepted two independent real batches. The project batch created
one project, one quest from the reviewed task list, and two original notes.
The media batch preserved one original note and its authored attachment
occurrence. One short source link remains unresolved in the project batch.
The quest opens its exact Library source. Other task rows remain in the
original note. The [M20 recovery proof](m20-portability.md#accepted-vault-pilot-recovery)
verified both batches together through the packaged export and restore.

M26-01 through M26-03 are complete for these pilots. M26-04 remains open.
Each additional family needs an exact preview, owner approval, its M8
workflow check, and reconciliation and acceptance before switching over.

## Complete source copy

The complete source-copy publication was the M26 recovery boundary. Native
source migration now carries reviewed evidence and attachments into the
canonical Library/Review records, preserving relative paths, occurrences and
exact checksums. Unreferenced acquired files remain recovery-only.

Verify the manifest and every file on publication. Restore the complete copy
to an isolated destination and compare file counts, checksums and canonical
links. Confirm search, family filtering, an inert text preview and an exact
download from the private browser. Track native conversions independently
against the M8 matrix. The runtime retirement decision is recorded in
[ADR 0042](../adr/0042-native-source-retirement.md); the historical archive
contract remains in [ADR m26](../adr/m26-vault-source-copy.md).
