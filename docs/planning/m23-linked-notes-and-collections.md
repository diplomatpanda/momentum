# M23 — Linked notes, memory and review collections

The owner can follow a note relationship, retrieve a durable memory through a known association, and reopen a curated review collection with its ordering and decisions intact. M8 found ordinary wikilinks, aliases, anchors and block references, along with notes in memory-named areas and query-backed review material. The current Library model supports canonical items, tags, search and project or quest links. [M8 workflow map](../vault-audit/workflow-map.md) · [Data model](../../DATA_MODEL.md)

## Work packages

1. **M23-01 · First PR — canonical note graph.** Add a read model for note-to-note relationships with source item, target item, relation type and optional heading or block anchor. Resolve relative links and aliases during [M26](m26-vault-migration.md) dry runs, retain unresolved and ambiguous targets for review, and preserve the original Markdown. Add backlinks and forward-link views that survive archive and restore. Test a renamed target, a duplicate alias, a heading link, a block reference and a missing target.
2. **M23-02 · Memory retrieval.** Define a reviewable memory classification using existing Library content and explicit tags or properties. Keep the original note, date and source links. Add retrieval by date, project, quest, tag and full-text search. Add retrieval by person when the M25 relationship contract is available. A memory result shows why it matched and opens the source context. Apply the same explicit context selection to these notes as to other Library items. Test a dated memory linked to a project and a second memory with no classification.
3. **M23-03 · Curated and review collections.** Add saved collections with a name, ordered members, optional filter definition, source query text and owner decisions. A collection can be manually curated or generated from a reviewed property filter. Preserve its source and show when it was last refreshed. Test a review list where an item is accepted, deferred or dismissed, preserving the decision and order across refresh and reload.
4. **M23-04 · Migration and recovery proof.** Extend the [M26](m26-vault-migration.md) mapping and [M20](m20-portability.md) export fixtures with graph edges, anchors, memories, collection membership and review decisions. Preserve later edits and remove only unchanged batch-owned relationships during rollback.

## Interfaces and exit

Use canonical content item IDs and versioned relationship records. A stale reorder or decision returns a visible conflict and leaves the prior order intact. Search and detail routes expose link provenance and backlinks. An imported collection never silently changes a project or quest. Exit when a reviewer can follow a renamed note, retrieve a linked memory, reopen a saved review collection and restore all of those relationships from an export.

### M23-01 resolver/read-model handoff

The M26 resolver may emit one local-owner `note_relations` row per authored occurrence:
`requestId`, stable `callerId`, optional batch `importId`, owner key, source
canonical item ID/version/checksum, stable occurrence locator, exact
`rawTarget`/`rawFragment`/`rawLabel`, `relationType`, explicit
`targetItemId` (only when resolved), `targetStatus`, `anchorStatus`, and
canonical `targetCandidateIds`. The resolver must not include filesystem paths,
infer a target from a near match, or mutate the workspace during a dry run.
The resolver caller must replay the same payload safely; a changed payload uses
the current relation version for compare-and-swap, and retirement preserves the
stable relation ID. Momentum validates local ownership and bounded canonical
candidate IDs before storing those fields and exposes bounded forward/backlink
lists. The context route re-reads the current canonical target body and returns
plain sanitized target context plus a bounded source occurrence window. It
reports source checksum/version drift as stale, never returns a full source
body, and never returns a target href for unresolved or ambiguous rows. Archive
and rename preserve canonical IDs and links.

### M23-01 release evidence

Release `306c944` applied `0020_note_relations` on the private deployment.
Readiness verifies the migration and the canonical note relation table.
Disposable PostgreSQL and Chromium checks covered stable relation replay,
forward and backward navigation, stale and archived states, and bounded
source context. The prior image passed a retained-schema rollback rehearsal
that created, renamed and archived fixture notes while preserving their
canonical relation. Pre-release and post-release operational backup restores
also passed. [Note relation checks](../../tests/m23-note-relations-dal.spec.ts)

### M23-02 core retrieval release evidence

Private Unraid release `397e9e9` added the Memories view in the Library
through app PR #111, with the source pinned in server_manager PR #51.
Active canonical notes with the `memory` tag can be retrieved by text,
tag, inclusive date bounds, project, and quest. Results link to the
original source context and show why the note matched.

The full disposable release verification passed 442 browser, 39 storage,
and 31 worker checks. The manual and keyboard filter journeys were checked
at phone and desktop widths. The previous image retained a synthetic
tagged note and its original context, alongside the template receipts,
on the same `0023_workspace_templates` schema.

All seven services passed live health. Private read-only browser smoke
opened Memories from the Library and submitted its filter at 393px and
1440px. The migration ledger remained on 0023, and backup restore drills
passed before and after the release.

This release preceded the person-linked filter, review collections, and
portable recovery.

### M23-03 manual collection slice

The first collection slice is deliberately manual and reviewable. Migration
`0025_review_collections.sql` adds owner-scoped collections, retained member
rows, and durable action receipts. Members store only the canonical Library
item ID plus the item version/status observed when they were added; they never
copy note content. Collection and member writes use owner-composite foreign
keys, restrict canonical item deletion, retain removed members and their
decisions, and expose only one active member at each position. Reorder is one
compare-and-swap transaction that uses safe intermediate positions before
assigning the requested order.

Every create or mutation request supplies a request ID and payload-bound
receipt. The durable receipt stores only bounded collection identity/version
metadata; replay re-reads the canonical collection without performing a second
mutation, so it reports the honest current version. Replaying the same request
and payload is idempotent; reusing the request ID with a different payload
conflicts. Collection version, member version, and canonical item version
checks fail closed when the review is stale. Archive and restore are explicit
and reversible. Accept, defer and dismiss are collection-local decisions and
do not write Library, project, quest or agent data.

The small `/collections` review surface is reachable from Library and is
responsive at the synthetic desktop and phone widths covered by
`tests/m23-review-collections.spec.ts`. The first slice supports explicit
Library/checkpoint-style canonical items only; filter execution, generated
collections, agent access, and additional source kinds remain planned follow-up
work. Readiness requires the collection schema. Portable restore still needs a separate compatibility proof for collection state.

### M23-02 and M23-03 release evidence

Private Unraid release `2578fd4` applied `0025_review_collections` through
Momentum PR #117 and the exact source pin in server_manager PR #54. The
Memories view can filter memory notes by an explicitly selected person. The
Library links to manual collections with ordered items and review decisions.
Collections show a retryable unavailable state if the database cannot load
the index or a detail page.

Exact disposable verification passed 433 primary browser checks, 23
worker-backed browser checks, one queue check, two database-unavailable
browser checks, 46 storage checks, and 31 worker checks. The previous image
passed a retained-schema rehearsal with synthetic collection records,
including member order, decisions, and receipts. Pre-release and post-release
backup restore drills passed.

All seven services passed live health. Read-only private HTTP and HTTPS
smoke checks opened the Collections index and the Memories person filter at
393px and 1440px. Populated collection and linked-person journeys used
disposable records.

This release shipped the manual collection workflow. Its M20 restore gate
accepted an empty Collections schema and rejected populated collection state.

### M23-03 and M23-04 release evidence

The generated collection follows the M8 Stage and Priority scenario. Edit
these review properties on the canonical Library item. Preview and confirm
a new or changed rule, then use Refresh for the saved rule. Manual pins keep
their order. Generated members retain their decision if they leave and later
return. A linked source note that has changed requires a new review.

The version 1 "momentum.review-collection" profile carries one manual or
generated collection with ordered membership, decisions, action receipts,
immutable refresh proofs, and their current and historical source notes. It
includes canonical links to notes, people, projects, and quests and preserves
gallery occurrences and attachment bytes for included Library items. Use the existing owner export and disposable fixture
containers with a version 1 selection containing one `collectionIds` entry.
Generated recovery restores the recorded snapshot and verifies the proof.
M26 dry-run mappings preserve authored query text as evidence and require an
explicit reviewed mapping for Stage and Priority.

Momentum PR #140 released `6d5cdba7da2d692027868d57cbb40f6e0c041c3c` on private Unraid through
server_manager PR #65. The additive migration
`0038_generated_collection_persistence` is active. All seven services passed
health checks. Read-only browser checks opened Library, Collections, and
Memories at 393px and 1440px. The private HTTPS readiness check used the server CA.

Both repository verification commands passed on the deployed revision.
Integration covered 135 storage checks, 39 Movement checks, 37 worker checks,
one queue browser check, and 501 primary and 23 worker-backed browser
checks. The primary and worker-backed browser suites skipped 89 and
7 gated checks, respectively. The focused collection journey also
checked keyboard focus, Axe, and horizontal overflow at 320, 393, 768,
1024, and 1440px.

Packaged recovery passed for the manual and generated fixture collections,
including offline validation, disposable restore, and attachment bytes.
PostgreSQL round-trips covered exact replay and current and historical source
links. The previous image read and edited manual collections against an
upgraded fixture with populated generated data. The pre-release and
post-release operations backup restore drills passed.

See the [generated collection ADR](../adr/0031-generated-review-collections.md).
