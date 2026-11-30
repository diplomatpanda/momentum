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

## HQ migration preview

Use a fresh verified snapshot and the current workspace for every migration.
With `DATABASE_URL` set to the intended workspace, run the read-only
`node scripts/vault/hq-read-workspace.mjs --output "$EVIDENCE/workspace.json"`
and supply that file to the preview. It includes accepted vault identities and
Movement Review occurrences, including archived decisions.

`hq-preview.mjs` creates a private, deterministic reconciliation proposal for
the live HQ vault. It accounts for Project Areas, Projects and sub-projects,
the Project Store task rows, master and Inbox tasks, Review rows, authored
Notes, resources, archived Notes, links, and media. It never writes workspace
records. The optional live export attaches only exact source-key or source
path/checksum matches. Name-only matches are marked for review, and checksum
drift is reported.

```sh
node scripts/vault/hq-preview.mjs --vault "$VAULT" \
  --snapshot "$PRIOR_SNAPSHOT" \
  --dry-run "$EVIDENCE/dry-private.json" \
  --live-reconciliation "$EVIDENCE/live-reconciliation.json" \
  --private-output "$EVIDENCE/hq-preview.json" \
  --portable-output "$EVIDENCE/hq-preview-summary.json" \
  --decision-output "$EVIDENCE/owner-decisions.md"
```

The private report is the input for the reviewed migration writer. The
portable summary contains counts, decisions, and fingerprints without source
paths, titles, URLs, or Markdown bodies. Keep both outputs outside Git and
outside the source vault. `--snapshot` is a prior verified source used for
exact added, removed, and changed file accounting. `--dry-run` preserves the
existing parsed link and attachment evidence. Review rows are reconciled by
source checksum and occurrence position, including owner-deleted rows.

### Apply an HQ batch

The following commands use the HQ preview above. Put selected source keys
in a private JSON array. The planner includes their Project ancestors, area
and context Notes. Use `--all` in place of `--keys` when reviewing the
complete catalog. Keep personal manifests, decision files and source bytes
outside the repository.

```sh
node scripts/vault/hq-migrate.mjs plan --preview "$EVIDENCE/hq-preview.json" --keys "$EVIDENCE/keys.json" --output "$EVIDENCE/batch.json"
node scripts/vault/hq-migrate.mjs apply --plan "$EVIDENCE/batch.json" --confirm "$BATCH_SHA256" --snapshot "$SNAPSHOT"
node scripts/vault/hq-migrate.mjs status --plan "$EVIDENCE/batch.json"
```

Start against an isolated restored workspace. Review the proposed entries,
held decisions and counts. `--confirm` binds a write to the SHA-256 printed
for that exact file. Use `--decisions FILE` when planning to record reviewed
per-source decisions. For example, an entry with `{"decision":"create","promoteTo":"quest"}` turns a selected task line into a Quest. Use `"project"` for a Project or `"task"` to keep an individual Task. A repeated apply of the same batch returns its receipt.

For authored links and media, use `graph-plan --preview PREVIEW --plan BATCH
--output GRAPH`. Run `rehearse --plan GRAPH --snapshot SNAPSHOT --assets
ASSET_ROOT` on the isolated workspace, then `apply` with the graph file’s
own checksum and the same snapshot and assets directory. Check the linked
Note, backlinks, gallery order and a verified download in the UI. Keep the
database and managed assets together for recovery. To reverse a batch, use
`rollback --plan FILE --confirm SHA256`, starting with its graph. Resolve any
reported owner edits before modifying shared records.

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

## Review a bounded pilot

Use a fresh verified private copy and keep the manifest and output outside the
repository. Select one project with one or two explicitly mapped tasks, a
linked source note and one supported attachment. If the source has no qualifying
project, the owner reviews an updated selection before applying a batch.

```sh
npm run worker:build
node scripts/vault/pilot-preview.mjs --snapshot "$SNAPSHOT" --project "$RELATIVE_PROJECT" --pilot "$MAPPING" --private-output "$MANIFEST" --portable-output "$AGGREGATE"
node scripts/vault/import.mjs preview --snapshot "$SNAPSHOT" --acquisition "$ACQUISITION" --manifest "$MANIFEST" --manifest-checksum "$MANIFEST_SHA256"
```

Repeat preview with the same inputs and compare the reported checksums. Keep
the privately reviewed mapping and file hashes with the snapshot. The import
commands require an explicit `DATABASE_URL`. Set the managed asset root and
byte limit for the target and rehearsal.

For a project with a larger task list, use the private dry-run report to find
one or two stable `task:` keys. Supply each with `--task-key`, select one or
two linked Markdown sources with `--source-note`, and select the exact
managed asset with `--attachment`. The preview stages only these paths and
the project. A selected task may come from the project or an admitted linked
note. Each quest points to its own source note. Other rows and links remain
in the original Markdown.

The import CLI also accepts the reviewed `momentum-vault-split-preview-v1`
format. The project scope creates a project, two original notes, and one
open quest with an authored link to the project. The media scope creates an
original note and one authored attachment occurrence. The selected paths,
checksums, task and attachment metadata, and reproduced dry-run digest must
match the reviewed document. Pass the original reviewed document and its
exact SHA-256 to `import.mjs preview`. Review, apply, reconcile, and accept
the resulting batches independently. All excluded task rows and references
remain in the original notes. A short link that the approved file set cannot
disambiguate across the vault remains unresolved.

The acquisition record is a private JSON file alongside the `snapshot` folder.
Use `version: 1`, the ordered `files` array of `{path, size, sha256}` records
from the verified copy, and `fingerprint` as the SHA-256 of compact UTF-8 JSON
for that ordered array. The operator CLI checks the reviewed closure against
this record. Fixture runs use a distinct receipt and a disposable database.

With the exact reviewed source arguments above, run `approve` with
`--confirm "APPROVE $PLAN_SHA256"`, then `apply`. Use `reconcile --batch
"$BATCH_ID"` and check the resulting workspace and source links. After reviewing
the result, use `accept --batch "$BATCH_ID" --confirm "ACCEPT
$RECONCILIATION_SHA256"`. Revoke a review with `revoke --batch "$BATCH_ID"
--confirm "REVOKE $APPROVAL_SHA256"`. Use `rollback` with the batch and
`--confirm "ROLLBACK $APPLY_RECEIPT_SHA256"` to reverse an unchanged pilot.

Export with the packaged owner CLI using `--accepted-vault --selection
"$SELECTION"` and the normal private output and asset roots. The selection
contains only `version: 1` and the explicit `acceptedBatchIds` array.
Validate and restore with the packaged disposable CLI. Switch a family
workflow after the owner checks its restored sources and output.

## Review a core family batch

The manifest format `momentum-vault-family-manifest-v1` uses `family: core`,
the acquisition fingerprint, and an exact list of Markdown sources with path,
size, and SHA-256. Its selection names the original notes, project roots,
project-linked task occurrences, and authored note links. Use the stable
source keys from the private dry run. An optional project source link can
point to a selected area note. Project checkpoints and task windows use
explicit reviewed mappings. An unresolved short link keeps its original
authored text and a reviewable relation.

Give an existing canonical note a reviewed version and fingerprint through
its `reuse` field. Keep existing forward dependencies in a separate review.
Pass the exact manifest and checksum to the existing preview, approval, and
apply commands. Use `inspect --batch "$BATCH_ID"` to see destination IDs,
versions, fingerprints and per-entry review reasons without changing the
batch. Keep this output with the owner's evidence.

The core route uses the shipped ledger and accepted recovery profile within
their existing bounds. The complete Obsidian vault remains the original
backup. A larger family or a new destination type needs its own verified
admission, rollback, and recovery support before applying real records.

## Publish a complete source copy

Prepare one index covering the exact acquisition. Use `version: 1` and a
`files` array containing each acquisition `path` and its M8 `family` ID.
Include a `libraryId` only when the accepted import ledger and current
canonical source prove the same original was imported. The index contains
private paths. Keep it alongside the acquisition outside Git.

Run the vault CLI from the packaged `owner-export` image using the Node
entrypoint. Mount the snapshot, acquisition and index read-only. Mount the
private managed asset root writable for the owner command and use the
reserved `vault-source-copy` child directory as the output. The directory
that owns the output must be private to the command's user. Linux
publication uses the packaged exclusive rename helper. The web service
reads the copy through its existing asset mount.

```sh
node scripts/vault/archive-copy.mjs publish --snapshot "$SNAPSHOT" --acquisition "$ACQUISITION" --index "$INDEX" --out "$ASSET_ROOT/vault-source-copy"
node scripts/vault/archive-copy.mjs verify --archive "$ASSET_ROOT/vault-source-copy"
node scripts/vault/archive-copy.mjs restore --archive "$ASSET_ROOT/vault-source-copy" --out "$DISPOSABLE_COPY"
node scripts/vault/archive-copy.mjs verify --archive "$DISPOSABLE_COPY"
```

Compare the acquisition fingerprint, file count, byte count, and linked
record count from publication and restoration. Back up the completed
directory as a unit in private storage. Use the same restore command to
verify a backup before publishing it at a new managed asset root. Recover
canonical records, managed media, and import receipts with the separate M20
profile before restoring the source copy under that asset root.
Keep the complete Obsidian vault. The source copy does not change or remove
its files.

A valid catalog can still identify a file whose payload was damaged after
publication. Downloads and text previews check the selected payload before
returning it. Use `verify` for a full integrity check.

## Native source migration and retirement

The Obsidian source-copy browser is a recovery feature only; native records are
the runtime source of truth. Build a deterministic plan from a verified
snapshot and an index. Pass only owner-reviewed referenced paths in the
references file. Unreferenced files are copied to recovery and never become
native context.

```sh
node scripts/vault/native-source-migration.mjs dry-run \
  --snapshot "$SNAPSHOT" --index "$INDEX" --acquisition "$ACQUISITION" \
  --references "$REFERENCES" \
  --output "$NATIVE_DESTINATION"
node scripts/vault/native-source-migration.mjs apply \
  --snapshot "$SNAPSHOT" --index "$INDEX" --acquisition "$ACQUISITION" \
  --references "$REFERENCES" \
  --output "$NATIVE_DESTINATION" --database "$DATABASE_URL"
node scripts/vault/native-source-migration.mjs check \
  --output "$NATIVE_DESTINATION"
```

The plan records exact SHA-256 evidence and a plan checksum. Applying the same
plan again is a no-op; a changed source or destination fails closed. When
`--references` is omitted with `--database`, the command derives reviewed
paths from the applied native import and review ledgers. The database option
records native source provenance in migration 0060 and `check --database`
validates the current provenance and attachment rows. Legacy browser pages
redirect to Library and source-copy APIs return `410 Gone`.

If the owner process is killed during publication, an unpublished
`.vault-source-copy-*.partial` or `.vault-restore-*.partial` directory may
remain beside the requested output. Confirm the owner process has stopped
and scope cleanup to that temporary directory. A new copy uses a fresh
staging directory, and the Library opens only the published archive.
