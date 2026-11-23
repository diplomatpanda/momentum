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

Imported embed recovery, replacement and rollback reconciliation, and the
aggregate size review remain open. The published M8 inventory identifies
format counts and total bytes. The size review needs the private per-file
metadata to count items above the configured and maximum asset limits.
PNG and JPEG remain inline. HEIC, MP4, and PDF use labeled downloads.

M24 closure covers one canonical note per gallery, including mixed formats
and intentional repeats. Recovery of a single attachment record linked to
multiple notes or agent artifacts is tracked with [M20](m20-portability.md).
