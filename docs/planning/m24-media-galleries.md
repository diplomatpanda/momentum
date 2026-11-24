# M24 — Media library and galleries

The owner can open media captured from the vault, see the intended gallery order and captions, follow each asset back to its source note, and recover the same gallery after restore. M8 found image, video, PDF and other attachments, including multiple image embeds in several notes. [M8 workflow map](../vault-audit/workflow-map.md) · [M26 migration](m26-vault-migration.md)

## Work packages

1. **M24-01 · First PR — asset records and safe delivery.** Define attachment records with canonical source item, original relative reference, media type, byte size, checksum and stable order. Store bytes in the managed private asset area used by [M26](m26-vault-migration.md). Enforce bounded size and allowed delivery types, preserve unsupported files for download or a clear fallback, and never execute embedded content. Test PNG, JPEG, HEIC, MP4 and PDF metadata with a tiny fixture.

M24-01 uses the private `MOMENTUM_ASSET_ROOT` volume and never writes files
under `app/static` or `public`. The database reference is created only after a
bounded, checksum-addressed blob has been flushed and atomically published.
Missing configuration or bytes fails closed. See [ADR 0014](../adr/0014-private-asset-storage.md).
2. **M24-02 · Gallery view.** Add a media view for a source note with ordered items, optional captions and links back to the source section. Preserve duplicate references only when the source document intentionally repeats them. Add keyboard navigation, touch controls, reduced motion and a readable unavailable-asset state. Test a multi-image gallery, a mixed image and video gallery, a missing asset and a caption containing special characters.
3. **M24-03 · Import and reconciliation.** Extend the [M26](m26-vault-migration.md) manifest with asset checksums, source-relative references, gallery order and caption provenance. Re-importing an unchanged source reuses one asset record. A changed asset creates a reviewable replacement. A later user caption or reorder survives rollback. [M20](m20-portability.md) exports the bytes or a verified asset reference and restores the gallery in a clean environment.
4. **M24-04 · Content review.** Sample the private vault's actual formats and sizes using aggregate metadata. Decide which formats receive inline previews, download links or preserved source references. Keep real paths and media bytes in private evidence.

## Interfaces and exit

Asset records are linked to canonical Library items and retain source checksums. File delivery is limited to managed assets. An agent can receive media only after explicit selection and permission. Exit when the synthetic gallery opens in order with captions, HEIC and MP4 preview or fallback works, and a synthetic M20 restore reproduces the asset checksums and source links. M26 uses the same checks on an imported gallery before switching that workflow.

## Media restore guard release

Momentum PR #125 rejects mixed, duplicate, and ambiguous source
references before restore provisions asset bytes or writes rows.
Dry run reports the rejected reference evidence. Supported single
canonical source restores and exact replay passed on disposable
PostgreSQL.

The release runs `c9a00e34c873d1288beb6e760c9fa2dab5c536bf` on schema 0027, pinned by
server_manager PR #58. The exact application tree passed
both full verification commands with 466 browser, 71 storage, and
31 worker checks. The targeted restore suite passed 42 tests.

Live checks matched the packaged restore script to the archived
release and verified all seven services, the previous release pointer,
and the read-only web asset mount. Both backup restore drills passed.
Read-only private Chromium checks passed at 393px and 1440px. Restore
behavior was exercised on disposable data.

## Gallery editing and selected-note release

Momentum PR #132 and server_manager PR #61 shipped `5734f72` on schema 0027.
Owners can change captions and reorder a note's gallery. The packaged
selected-note export keeps the attachment IDs, versions, caption and order,
and writes each checksum once. Disposable recovery reproduced the same
attachments and refused conflicting or corrupt data.

The exact application tree passed both verification commands with 478
browser, 96 storage, and 31 worker checks. Read-only LAN smoke passed at
393px and 1440px, and all seven services were healthy. Backup restore drills
passed before and after deployment. The previous source revision is retained
for rollback. The proof of editing and recovery used synthetic data.

PNG and JPEG open inline. HEIC, MP4, and PDF use labeled downloads.

## Imported gallery reconciliation and recovery

M24-03 shipped in Momentum PR #134, pinned on Unraid by server_manager
PR #62. The deployed app revision is `0d4b9d1b5a61e446cddd029b7b340e9b473b86fb` on
schema 0036. [ADR](../adr/m24-imported-gallery-recovery.md)

- A canonical note gallery keeps source order, caption provenance, missing
  and ambiguous placeholders, and intentional repeated embeds. Repeats share
  checksum-addressed bytes.
- The named selected-note v2 profile exports and restores that evidence.
  A disposable database verified mixed-format import, exact replay, replacement
  proposals, and clean recovery, including a gallery with no available bytes.
  An isolated M26 rollback rehearsal preserved later caption and order edits.
- Both exact application verification commands passed with 480
  browser, 105 storage, and 31 worker checks. The previous web release also passed
  readiness against the additive schema. Private browser smoke passed at 393px
  and 1440px. All seven services were healthy, and the pre- and post-release
  backup restore drills passed. Gallery data was verified on synthetic fixtures.
- The post-release drill initially rejected the intentional jump from
  `0027_portfolio` to `0036_gallery_occurrences`. The operations PR recognizes
  that named transition and requires the restored gallery occurrence table.

## M24-04 format and size evidence

Two byte-identical private M8 reports cover 2,028 readable source files
and 1,509,897,797 bytes from the verified November 22, 2026 snapshot.
Both match the published inventory totals. The table groups existing
manifest rows by lowercased extension and compares integer byte sizes.
A file exactly at the threshold is within that limit.

| Recorded format | Files | Above 50 MiB | Above 128 MiB | Above 512 MiB |
| --- | ---: | ---: | ---: | ---: |
| PNG | 277 | 0 | 0 | 0 |
| JPG / JPEG | 245 | 0 | 0 | 0 |
| HEIC | 10 | 0 | 0 | 0 |
| MP4 | 35 | 5 | 0 | 0 |
| GIF | 1 | 1 | 0 | 0 |
| PDF | 2 | 0 | 0 | 0 |
| Other non-Markdown formats | 71 | 0 | 0 | 0 |
| Markdown | 1,387 | 0 | 0 | 0 |
| **Total** | **2,028** | **6** | **0** | **0** |

A 128 MiB deployment limit covers all six files above the previous 50 MiB
limit. It applies to all approved attachment types. PNG and JPEG use inline
delivery. Other detected types use private downloads. M26 rechecks the
approved source bytes and checksum for each import. Unresolved references
and source files above the effective admission limit stay reference-only.
Portable recovery can verify existing managed assets through its 512 MiB
format ceiling, including after a deployment limit is lowered. The underlying
source names, paths, checksums, and media remain private.

### M24-04 release evidence

Momentum PR #142 released `df8c9e4813f9a07a3f8ea23edb6d857b70c1a6d4` on Unraid through
server_manager PR #66. The web service verified its 128 MiB limit and
read-only asset mount. All seven services were healthy, and readiness
passed over HTTPS with the private CA. Read-only LAN smoke passed at
393px and 1440px. Both operational backup restore drills passed.

In the disposable Linux rehearsal, two 128 MiB downloads matched their
checksums and increased peak web-process RSS by 21.4 MiB against a 64 MiB
budget. Readiness passed 38 checks during transfer. First bytes arrived
in about 4.00 seconds and the paced transfers took 16.91 and 16.92
seconds. Browser downloads succeeded at 393px and 1440px. The previous
image resumed service with the 50 MiB cap and verified the retained asset
bytes in the rollback rehearsal.

The packaged v1 and v2 gallery profiles each validated offline and
restored into disposable PostgreSQL with exact replay. The mixed fixture
included two unique 128 MiB assets, a repeated checksum, and an unresolved
embed in v2. Both full verification commands passed, including 137
storage checks, 503 primary and 23 worker-backed browser checks.
The two browser suites skipped 89 and 7 gated checks,
respectively. File checks included the exact 50, 128, and 512 MiB boundaries
and one byte above each. The browser review also found and fixed an existing
project-resume ranking bug for timestamps with fractional seconds.

Use the [private asset storage ADR](../adr/0014-private-asset-storage.md)
for the download and recovery contract.

M24 closure covers one canonical note per gallery, including mixed formats
and intentional repeats. Recovery of a single attachment record linked to
multiple notes or agent artifacts is tracked with [M20](m20-portability.md).
