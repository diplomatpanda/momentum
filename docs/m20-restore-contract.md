# M20-02 bounded restore preflight

The M20-02 slice consumes schema-version 2 bundles, or schema-version 3
bundles with the M23 note-relation extension, only after `validateBundle`
succeeds.
`node scripts/m20-restore.mjs --dry-run --bundle <bundle>` performs a
credential-free preflight and reports restore counts, topological insertion
order, and attachment metadata. It does not open a database or write asset
bytes. Legacy attachment records remain explicit
`pending_m24_attachment_contract` entries.

Grouping-enabled bundles carry canonical quest parent and milestone IDs. The
validator requires every quest in such a bundle to include both fields, checks
same-project references and acyclic parent order, and the disposable target
must include migration `0019_quest_grouping`. Older bundles without grouping
fields remain accepted on both the pre-0019 and grouped disposable schemas.
On a grouped target, a legacy bundle reads the grouping columns during replay:
non-null parent or milestone edges reject the replay, while an all-null legacy
projection is accepted. Envelope IDs must match identity-bearing record IDs.

Database restore is exposed only as `restoreToDisposable({ sandbox,
bundleDirectory, disposable: true })`, where `sandbox` is issued by the
disposable test factory in the same process after migration. The factory keeps
the transaction capability private and issues only an opaque begin/name/nonce
handle after attestation. A raw SQL client, spoofed handle, `DATABASE_URL` fallback, stale nonce, or implicit production
selection is rejected. The attested destination name must use the
`momentum_m20_` fixture prefix; the exact public table inventory and migration
set (`0001` through `0017`, then the supported `0018`–`0026` combinations)
are checked on every initial/replay transaction. Canonical
seeded companion identities are checked, grants and unrelated operational
tables, and clean weekly tables must be empty. M24 asset tables must be empty
for an initial restore or exactly equal to the media bundle for an idempotent
replay; all other product tables follow the same empty-or-equal rule.

The `0021_people_identity` destination requires the full `0020` migration
inventory and all six People tables. Those tables must be empty until the
People portable record contract is available. Preflight rejects existing
People records, malformed inventories and unknown migrations before
provisioning assets or writing workspace rows.

The `0022_relevance_suggestions` destination requires the full `0021` inventory
and the Discover decision table. That table must be empty because the current
bundle covers canonical workspace data. The preflight rejects existing
Discover decisions before provisioning assets or inserting workspace records.

The `0023_workspace_templates` destination requires the full `0022` inventory
and the three template tables (`project_templates`, `quest_templates`, and
`template_apply_receipts`). The current v3 bundle has no template row contract,
so all three tables must be empty and every project and quest must have null
`source_template_id`, `source_template_kind`, and `source_template_version`.
These checks run for both initial restores and replays, before asset
provisioning or workspace-row writes. Partial or unknown template inventories,
template rows, receipts, and template provenance are rejected; restore does not
copy or synthesize provenance.

The `0024_people_interactions` destination requires the full template schema,
including its empty-template and provenance checks. It adds five interaction
and relationship tables that must be empty. The `0025_review_collections`
destination adds the collection, membership, and action receipt tables to
that exact inventory. All three must be empty. The exact `0026_synthetic_import_ledger`
destination additionally requires `import_batches`, `import_ledger_entries`,
`import_blob_leases`, and `import_operation_receipts`; all four must be empty
because the current bundle has no durable import-ledger record contract.
Preflight rejects existing interaction, collection, or M26 ledger state before
assets or workspace rows are written. Portable records for this state require a
later bundle contract.

The M17 additive `0018_movement_assistant` schema is accepted only when its
`assistant_requests` table and `assistant_guide` runs are empty. Its canonical
Movement identity and two grants are part of the destination attestation, but
Movement request history is outside this portable bundle and is never silently
discarded or merged. Bundles containing `assistant_guide` attempts are rejected
before any destination work.

The restore transaction inserts content, projects, milestones, quests,
prerequisites, source links, project events, attempts, review run events, and
artifacts in dependency order. A conflict or constraint failure rolls back the
single transaction. Attachments remain validated and reported, never silently
dropped. Media-enabled synthetic records are provisioned only when the caller
supplies an explicit private `assetRoot` to the disposable restore. Each
unique checksum is verified from the bundle, atomically published under the
M24 checksum-addressed root, and then inserted as one published blob row
before ordered attachment references. Replay compares attachment metadata and
reuses immutable bytes. Mismatch fails before the transaction and cannot
create a new database reference. No production restore, vault read, or
ambient `MOMENTUM_ASSET_ROOT` fallback is allowed.
The destination advisory fence is held through the locked destination
comparison: divergent state fails before media publication, while an equal
replay may verify or repair its already-authorized immutable bytes before
returning.

The M13 prerequisite schema has no prerequisite-specific event table or event
payload contract. This slice therefore restores the versioned prerequisite row
(`id`, request, links, removal fields, and timestamps) as the authoritative
history and does not synthesize a `prerequisite_added` event.

Schema-version 3 relation bundles require the exact `0020_note_relations`
migration in addition to the existing disposable migration set. A grouped
bundle still requires `0019_quest_grouping`; the two gates are independent.
Relation rows are restored after canonical content items and compared by
stable relation ID, owner-scoped caller identity, request identity, raw
target/anchor fields, ordered candidate IDs, target/anchor state, lifecycle,
timestamps, and version. Only UUID/timestamp representation and lowercase
checksum representation are normalized for database comparison. A mismatch
fails before any new relation or media reference is visible.

Movement Review bundles use the opt-in M20 profile version 2 and require the
`0042_movement_review` and `0043_movement_review_assistant` migrations on the
target. The source and item closure preserves authored queue positions,
decision receipts, conversion targets, and assistant turns. A v1 bundle from
before those migrations remains valid and is not widened with newly created
review rows; a bundle that contains review records without the v2 profile is
rejected before any destination write.
