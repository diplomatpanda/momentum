# M25 — People and light network relationships

The owner can keep a small personal network record, see relevant notes and projects, record dated interactions and follow-ups, and find the next relationship action without creating a sales pipeline. M8 found people and network-shaped folders and notes. The migration must preserve identity and provenance before adding convenience views.

## Work packages

1. **M25-01 · First PR — person records and identity review.** Add owner-scoped person records with display name, aliases, optional organization, contact channels, notes and versioned merge candidates. Keep imported source references and never merge similar names automatically. A duplicate candidate shows its evidence and requires an explicit owner decision. Test two people with the same display name and one person referenced by aliases.
2. **M25-02 · Interactions and linked work.** Add dated interaction records with source note, summary, channel and optional follow-up date. Link people to Library items, projects and quests through canonical relationship records. Keep source provenance when the owner corrects an interaction. Test one person linked to a project, a memory note, an imported source and an open quest.
3. **M25-03 · Follow-up and privacy controls.** Add a lightweight next-action view with snooze, complete and reschedule actions. Preserve explicit owner status and version conflicts. Show contact records in search only when selected by the owner, and exclude them from agent context unless explicitly supplied and permitted. Test a completed follow-up, an overdue one and a stale edit.
4. **M25-04 · Migration and recovery.** Extend [M26](m26-vault-migration.md) source mappings with person identity, aliases, organization values and interaction references. Preserve uncertain matches as unresolved entries. Add people and relationships to [M20](m20-portability.md) fixtures and restore checks.

## Interfaces and exit

Person IDs remain separate from Library and project IDs. Every imported field retains its source note and batch provenance. Deleting a link leaves the person, note and project intact. Exit when a reviewer can reconcile two ambiguous identities, open a person’s related work, record and complete a follow-up, and restore the relationship history without exposing contact details to an unselected run.

## M25-01 release evidence

Private Unraid release `3f57ad8` adds People to the saved Library. Migration
`0021_people_identity` stores owner-scoped records, aliases, immutable versions,
and explicit decisions on possible duplicates. Similar names require an owner
decision. The fixture Library keeps its original tabs.

The [People browser tests](../../tests/m25-people.spec.ts) used synthetic
records to exercise creation, edits, candidate review, and responsive access.
The exact release passed 402 browser checks, 31 storage checks, and 31 worker
checks on disposable Unraid. The live smoke checked People access at 393px and
1440px over private HTTPS and HTTP. Backup restore drills passed before and
after release. Rollback rehearsal proved the previous image could serve a
disposable database with migration 0021 while preserving People records.

## M25-02 release evidence

Private Unraid release `6e45c07` applied `0024_people_interactions`. The People
view now records dated interactions with an optional follow-up date, keeps
versioned source evidence when an interaction changes, and links a person to
an existing Library item, project, or quest. Removing a link retains its
identity and removal history. Creating an interaction and linking or unlinking
work support exact request replay.

Application PR #115 passed both verification suites on its exact tree, with
429 browser checks, 23 worker-backed browser checks, 45 storage checks, and
31 worker checks. Service pin PR #53 resolves the merged application commit.
All seven live services are healthy on `0024`. Read-only HTTP and HTTPS
browser checks passed at 393px and 1440px. The live workspace had no saved
person for the detail smoke check. Disposable tests verified the interaction,
relationship replay, source correction, and ownership paths.

Backup restore drills passed before and after the release. A separate rollback
rehearsal verified that the previous image preserved interactions, versions,
provenance, and relationship links on a disposable `0024` database.

Follow-up actions, explicit People search and agent selection, migration, and
portable recovery remain in M25-03 and M25-04.
