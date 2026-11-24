# Inventory an Obsidian snapshot

Use this local Node 22 tool to count and classify source files before choosing a migration batch. It reads files as data. Markdown features are lexical indicators and queries remain inert.

## Prepare a stable input

Choose a private destination outside the vault, repository and sync folders. Copy regular visible files from the selected vault, keeping their relative names and bytes. Skip symbolic links, junctions, special files, plugin settings, trash, dependency directories and caches. Record aggregate exclusion counts at acquisition time if those entries will be absent from the copy. Keep the snapshot time, source-relative manifest, per-file SHA-256 and tool commit in the private evidence folder.

Compare the visible file listing and checksums with the original after copying. If the source changed, repeat acquisition. The CLI takes an existing snapshot. The operator owns acquisition and access to the private folder.

## Run and verify

Use absolute local paths for the three arguments. Put the two output files in existing directories outside the snapshot. The private report contains source names, link targets and hashes. Review the aggregate report before sharing it.

```sh
node scripts/vault/inventory.mjs --snapshot "$SNAPSHOT" --private-output "$EVIDENCE/private-1.json" --portable-output "$EVIDENCE/aggregate-1.json"
node scripts/vault/inventory.mjs --snapshot "$SNAPSHOT" --private-output "$EVIDENCE/private-2.json" --portable-output "$EVIDENCE/aggregate-2.json"
node --test tests/vault-inventory.test.mjs
```

Compare both aggregate reports, the two private fingerprints and the file manifest against the acquisition checksums. Check unreadable files and Markdown coverage separately. Matching runs can reproduce the same exclusion or parse failure. Preserve the source bytes for any syntax or file that needs later review.

An inventory can count a query, tag or checkbox in a file. Understanding why the owner used a dashboard also requires tracing its source and confirming the decision it supported.

## M26-01 local dry run

The dry run consumes a copied snapshot and a mapping manifest, then writes a
private JSON manifest and an aggregate-only portable report. It never writes
workspace records or copies attachment bytes:

```sh
node scripts/vault/dry-run.mjs --snapshot "$SNAPSHOT" --pilot docs/vault-audit/pilot.json --private-output "$EVIDENCE/dry-private.json" --portable-output "$EVIDENCE/dry-aggregate.json"
```

Private records use typed deterministic source keys. Explicit note IDs and
note-scoped task block IDs take precedence. A task without an ID uses its
parent key and unique normalized text, so checkbox toggles and line shifts
preserve identity. Identical unkeyed tasks are held for review alongside
duplicate IDs and path collisions. Ambiguous aliases, missing heading or block
targets and changed unkeyed tasks remain visible.

Supply a prior private report with `--prior-manifest` when it uses the same
mapping file. The private batch identity includes the snapshot fingerprint and
mapping checksum. A rename proposal needs unchanged bytes and a shared
identity or a unique old and new checksum match. It retains both keys for
owner review.

Attachments record the source-relative path, owning record, authored occurrence
locator and position, raw target/fragment/pipe values, and whether hashing
succeeded. Verified `size`/`sha256` are present only when bytes were read
stably. Markdown `altText` and `caption` are emitted only for explicit Markdown
syntax; a numeric wiki pipe becomes `displayWidthPx` only when it is between 1
and 8192 pixels. Missing or ambiguous embeds remain unresolved metadata and do
not create an asset. A prior private manifest adds a bounded
`replacementProposals` review: unchanged occurrence keys can be replayed,
changed checksums are proposed for review, and source-checksum or metadata drift
fails closed into review. Duplicate occurrences compare by source key plus
locator, so shared bytes do not collapse authored occurrences. Unsupported
Markdown bytes remain accounted for as preserved originals. The portable report
contains aggregate counts and statuses without private source or batch details.

## M26-02 fixture preflight

`scripts/vault/preflight.mjs` is a library-only preparation boundary for a
later durable import worker. `prepareVaultImportPlan` accepts the exact private
dry-run bytes and checksum, an approved snapshot identity, and the selected
snapshot directory. It validates the dry-run schema and source fingerprint,
binds every listed source path to a regular non-symlink, non-hardlinked file,
re-hashes the snapshot with mutation checks, and returns an in-memory plan.

The plan retains bounded raw Markdown for record-bearing notes and preserves
attachment references in authored occurrence order. It reports only counts and
checksums in its contract metadata; it does not write a database row, managed
asset, import ledger, or output file. A changed snapshot, path escape,
reparse/symlink path, hardlink, invalid manifest checksum, or contract mismatch
fails closed before a plan is returned. The module has no standalone CLI and
must be exercised with synthetic fixtures until a later task defines the
durable import boundary.

Preflight uses a 50 MiB per-asset limit by default. The caller can supply the
effective managed-asset limit with `maxAssetBytes` up to 512 MiB. A reference
above the limit retains its original source, size, and checksum in the private
plan. Its reference-only delivery decision prevents a managed attachment write.

## Preview one owner-selected project

Run the preview against a private snapshot containing the intended scope. The
command follows confined local Markdown references up to its file and byte
limits. References outside this scope stay unresolved. Use a private mapping
with `formatVersion: 1`, and use absolute output paths outside the snapshot
and checkout.

```sh
node scripts/vault/pilot-preview.mjs --snapshot "$SNAPSHOT" --project "$RELATIVE_PROJECT" --pilot "$MAPPING" --private-output "$PRIVATE_MANIFEST" --portable-output "$SUMMARY"
```

Review the source closure, unresolved references, and proposed canonical
records locally. The command emits the SHA-256 of the exact private manifest
bytes alongside aggregate counts. Keep the source snapshot and private
manifest together. The reviewed plan codec can revalidate their identity and
remains read-only. The existing import and rollback command path accepts only
the pinned synthetic fixture.
