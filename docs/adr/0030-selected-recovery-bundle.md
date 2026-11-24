# ADR — Owner-selected recovery bundles

## Status

Implemented behind the packaged selection and disposable restore commands.
The reviewed vault writer and accepted-pilot evidence are separate release
gates.

## Decision

Keep the existing portable project, recurrence, and media formats readable.
A new `momentum-selected-recovery` manifest lists a versioned set of owner
selections, exact migration ledger, record counts, record-file checksum, and
checksum-addressed assets. The selected root descriptor is UTF-8 JSON with
`version: 1` and at least one populated selector. Supported selectors include
`projectIds`, `questIds`, `runIds`, `itemIds`, `personIds`, `collectionIds`,
`recurrenceIds`, `weekStarts`, and `acceptedBatchIds`. Direct reviewed history can also be
selected by Movement request, template receipt, and Portfolio receipt ID.

The exporter runs a repeatable-read, read-only snapshot. Explicit projections
allowlist each portable field and follow canonical references. Reachable
Movement requests, receipt history, and import provenance are discovered
inside that snapshot. Unsupported state blocks the selection. Content items
shared across projects retain their identities without automatically selecting
the other projects that happen to point to them. Attachment references keep
their owner, ID, and caption. Each checksum is stored once. The profile
excludes operational agents' leases, native sessions, runner tokens, and
provider configuration.

The non-root `owner-export` image accepts `--selection` with the explicit
private roots and destination already used by the original exporter.
`m20-restore.mjs --dry-run --bundle <directory>` validates the selected format
without opening a database. The `restore-fixture` target provisions a new
isolated destination. Use it only on a disposable database service whose
empty administration database and role are both named `fixture`. The
application database and its credentials are absent from the rehearsal
network. The CLI closes the generated destination after verification.

The restore capability is issued by the factory after migrations and records
the clean seeded baseline. Exact replay requires matching rows and bytes.
Foreign or conflicting rows and unexpected media fail before publication.
Accepted Coordinator reviews replay their recorded acceptance transition
through the existing database guards. Operational PostgreSQL backups retain
their separate recovery contract.

## Vault pilot boundary

The explicit vault preview reads only an owner-selected snapshot and bounded
source closure. It does not write to Momentum. The integrated apply and
rollback writers still prove the checked-in synthetic scope. The reviewed
real-vault authority schema is held until the canonical writer can revalidate
the exact private manifest, bind it to the approval and durable ledger, and
exercise apply and rollback in a disposable workspace. M20 remains open until
an accepted real pilot is restored and verified.
