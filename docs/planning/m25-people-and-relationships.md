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

## Scoped People search release

App PR #127 adds an explicit People scope in unified search. The owner
chooses the people to search and whether to include contact details.
Opening Workspace search leaves People options unloaded. Results link
to the selected Person card. A late response from an earlier search
cannot restore contact details after the owner changes that choice.

The release runs `2d715b531bdba3de8cd730f1d1672c047f719f02` on schema 0027, pinned by
server_manager PR #59. Exact application verification passed
474 browser, 71 storage, and
31 worker checks. Synthetic tests exercised person
selection, contact opt-in and opt-out, stale replies, keyboard focus,
and canonical navigation.

The private live smoke checked the opt-in controls at 393px and 1440px,
including a single Escape from a populated input, focus return and the
selected-search boundary. PR #128 corrected the keyboard issue found in the
first rollout, which restored the previous healthy revision. All seven
services were healthy, the previous revision remained available for
rollback, and both backup restore drills passed.

That release shipped People search ahead of the follow-up and recovery work below.


## Follow-up and recovery closeout

The Library People view owns follow-up review. The workspace uses New York
calendar dates. Use the person's detail to review interaction state and
use the follow-up queue to act on due records. An explicitly linked
quest can open that person's People record.

The [M25 architecture decision](../adr/m25-follow-ups-guide-and-recovery.md)
documents the pre-M25 image boundary, explicit Guide summary consent,
and the selected recovery profile. M26 can use the separately revisioned
synthetic mapping to review aliases and uncertain matches before vault
migration.


## Selected People recovery

Use an explicit selection file with \`kind\` set to \`people\`, a list of
canonical \`personIds\`, and an \`includePrivateContacts\` boolean. If a
duplicate decision names two people, select both to preserve that decision.
Set the contact choice to false for the projection with structured contact
channels and contact-field source links redacted. Treat selected notes and
interaction summaries as private content.

Run the published owner-export image with explicit private selection, export,
and asset paths. The restore fixture image provisions an attested disposable
database from \`TEST_DATABASE_URL\`.

```sh
node scripts/m20-export.mjs --people --selection /private/selection.json \
  --export-root /private/exports --out /private/exports/people \
  --asset-root /private/workspace-assets

node scripts/m20-restore.mjs --people --dry-run \
  --bundle /private/exports/people

node scripts/m20-restore.mjs --people --restore-disposable \
  --bundle /private/exports/people --asset-root /private/restore-assets
```

The profile stores identity versions, follow-up receipts, removed links, the
source notes identified by recorded evidence, and required linked work and its
media. For legacy provenance with no historical checksum, it records the existing
source identity, version and locator and represents the checksum as unknown.
The application can restore a reviewed earlier collection bundle on the
additive schema using that bundle's published profile contract.


## M25-03 and M25-04 release evidence

On 2026-11-24, Momentum PR #144 merged exact app commit
`00df2114949487d77384afef3033c0cbfe048ea8` into Gitea `main`.
The pin in server_manager PR #67 released that revision to `momentum-stack`.
Migration `0039_people_followups_privacy` is active, all seven services are
healthy, and the web and worker use America/New_York for the workspace calendar.
The previous app source remains available for rollback with the additive schema.

Both `npm run verify` and `npm run verify:integration` passed on that exact
commit. Integration included 148 storage checks, 39 Movement checks,
38 worker checks, one queue admission journey, 509 browser checks, and
24 worker-backed browser checks. The operations contract passed 19 checks.

Packaged recovery round-tripped a selected person, a completed receipt,
linked media and a gallery occurrence on disposable PostgreSQL 17 with both
contact choices. The previous image served the upgraded disposable schema
and retained completed state and history through an ordinary metadata edit.
The pre- and post-release PostgreSQL backup restore drills passed.

Read-only Playwright checks passed over private HTTP and HTTPS at 393px
and 1440px, including switching to completed follow-ups and verifying that
Guide People access was off by default. The live workspace had no People options
during the smoke check. Synthetic runs exercised the full picker,
selected content, stale previews, permission revocation before dispatch,
and exclusion of scoped run output from later context selection.
