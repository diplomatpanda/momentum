# M8 closeout — the HQ vault

**The migration needs a way to keep a short list of the work that matters this week.** That was the owner's decision when opening the old dashboard. One query can supply eligible candidates, but its filters and sort order do not encode importance. M22 captures the weekly workflow. M26 can start its synthetic import rehearsal independently. [Workflow and batch decisions](workflow-map.md) · [Weekly shortlist brief](../planning/m22-weekly-shortlist.md)

The completed matrix records the owner's preferred review, memory and follow-up workflows alongside the vault evidence. It names any unresolved mapping and the M26 batch that needs it. The baseline pilot is the starting fixture for M26-01. Use the synthetic scenarios for the expanded cases. [Coverage matrix](workflow-map.md#content-coverage-and-acceptance) · [Synthetic scenarios](scenarios.md)

## Reproducible inventory

Two local scans of the November 22, 2026 snapshot using tool commit `d90b109` and Node 22.14.0 produced byte-identical private reports and byte-identical aggregate reports. At capture a verifier matched every included source path and raw-byte SHA-256 to the original. At closeout all snapshot hashes matched the acquisition manifest again, and the saved aggregate matched the committed report. The private evidence retains capture and tool metadata, source checksums and per-family sample references. [Aggregate report](aggregate.json) · [Inventory instructions](../../scripts/vault/README.md)

| Measurement | Result |
| --- | ---: |
| Included regular files verified against the original | 2,028 |
| Included bytes | 1,509,897,797 |
| Markdown files read and analyzed | 1,387 |
| Other included files | 641 |
| Configuration files counted before copying | 88 |
| Bytecode cache files counted before copying | 4 |
| Unreadable, invalid UTF-8 or oversized Markdown in the snapshot | 0 |

The complete source listing reconciled to 2,120 files. The 92 acquisition exclusions stayed outside the working snapshot, so the scanner reports zero further file exclusions inside it. The preliminary Markdown count is confirmed. Of the earlier 495 raw wikilink-pattern matches, 474 files had an ordinary wikilink in the analyzed body, 19 had embeds only, and two had only a raw match outside the counted body syntax. The earlier 92 files with Dataview-language blocks are confirmed, including seven with DataviewJS. An additional 362 notes contained a Tasks query. Families can overlap.

For ordinary note links the scanner found 1,630 resolved, 34 ambiguous and 1,425 unresolved source/target pairs. Repeated mentions within a note count once per distinct target. This is a conservative lookup against the scanned note paths, basenames and aliases. It does not reproduce the captured source application's full resolver or establish that every unresolved target is broken. Attachments and inline Markdown image paths are reviewed separately.

## Follow the pilot

Open the [synthetic expected-results manifest](pilot.json) alongside the [fixture vault](../../tests/fixtures/vault-inventory). The private evidence points to a dashboard and its scoped task source, an observed reused reference, and a separate observed attachment relationship. The synthetic example combines them to exercise the handoff while keeping source names private.

1. Open either synthetic project, follow its shared Library source to the embed and verify the PNG checksum. Both projects should lead to one canonical shared record. Report the ambiguous alias with both candidates.
2. In the example week, both tasks are open. Beta is important this week and Alpha is older. The weekly list contains Beta. Resolving Beta clears the remaining list and leaves a link to the completed work. Alpha stays open. These are acceptance expectations for the future workflow.
3. Rehearse M26's dry run twice against the same sources and compare stable identities, expected links, exceptions and bytes. M26 owns applying and reversing a batch. M20 owns the isolated restore before broader migration.

**Migration closeout:** M26 consumed this manifest through the reviewed native
source migration. Keep the verified source snapshot only as a recovery and
audit artifact; day-to-day weekly planning is now native Momentum behavior.
Nothing from the source snapshot was imported into the live workspace during
M8.
