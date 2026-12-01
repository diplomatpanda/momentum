# ADR 0047: Attested image representation reclaim

Status: implemented

M28 keeps the original SHA-256 and byte length as the canonical image identity.
Backfill may add a separately addressed verified representation (`gzip` or
lossless JPEG XL) while raw bytes remain available for rollback and old bundles.

Reclaim is deliberately two-step. The first pass atomically moves raw bytes to
the private `.rollback` area and reports zero freed bytes because a same-volume
rename does not release storage. A later pass purges only after the rollback
age has elapsed, the packed representation still verifies, the backup manifest
hash matches a verified database receipt with a restore drill, and the backup
file itself matches the original checksum and length. The explicit `purge`
phase can run the second step independently.

Maintenance checkpoints are bounded and written through a temporary file and
atomic rename. A row cursor advances only after that row succeeds, so an
interrupted or corrupt row is retried. State, bundle, rollback and managed
asset paths reject symlink traversal and non-private regular files. Existing
portable bundles remain unchanged; export and restore materialize packed
representations back to the canonical original bytes.

## Running the existing-image pass

Build the worker with `npm run worker:build`. Run the maintenance command with
the deployment's private database and managed asset root. Keep the checkpoint
outside the asset root and retain it for retries.

```sh
node scripts/image-storage-maintenance.mjs --phase inventory --state /private/image-maintenance.json
node scripts/image-storage-maintenance.mjs --phase backfill --state /private/image-maintenance.json --dry-run
node scripts/image-storage-maintenance.mjs --phase backfill --state /private/image-maintenance.json
node scripts/image-storage-maintenance.mjs --phase verify --state /private/image-maintenance.json
```

Repeat each phase until its JSON result reports `complete: true`. The default
batch contains 25 referenced blobs, including attachments of archived items.
A dry run uses a separate checkpoint cursor. A verified backup manifest and
its restore-tested database receipt are required for reclaim and purge.

```sh
node scripts/image-storage-maintenance.mjs --phase reclaim --state /private/image-maintenance.json --backup-manifest /backup/manifest.json --backup-receipt RECEIPT_UUID
node scripts/image-storage-maintenance.mjs --phase purge --state /private/image-maintenance.json --backup-manifest /backup/manifest.json --backup-receipt RECEIPT_UUID
```

The normal rollback window is 24 hours. The server deployment and production
backfill remain release operations. Local verification uses disposable data.
