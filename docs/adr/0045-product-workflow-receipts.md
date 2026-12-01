# ADR 0045: Local product workflow receipts

## Status

Accepted for the 57a–57j workflow slice.

## Decision

Store user-reviewed workflow drafts and resumable progress in one
`product_workflows` table keyed by workflow kind and an idempotent request ID.
Record workflow changes in the append-only `product_activity_events` ledger.
Keep backup evidence in a separate `verified_backup_receipts` table and expose
only rows that have a SHA-256 checksum, verifier, and verification timestamp.
The outcomes workflow records an explicit `useForAuto` opt-in. When enabled,
accepted reviewed quest outcomes may break an otherwise equal eligible Auto
assignment tie; capability and contextual eligibility always win. The review
digest stores a bounded collection and `digestDueKey` in the same durable
workflow receipt. An advisory due-key lock makes collection once-per-due
across tabs while preserving direct in-app links to each item.

## Consequences

The ten workflows share optimistic versioning and activity history without
introducing ten bespoke state machines. Workflow payloads remain bounded JSON
and are never prompts. The two explicit exceptions are reviewed outcome
preferences, which affect only the final Auto ranking tie-break after normal
eligibility, and local digest collection, which records a due marker and does
not trigger agents, OS notifications, or external actions. The workflow pages
can be linked from navigation independently of existing Hideout, camp, and
weekly editor ownership. A future workflow that needs strongly typed domain
data must add a focused table rather than treating this payload as a
substitute.

## Backup verification

The Recovery page reads receipts written by the local bundle verifier. After producing a portable bundle, run `node scripts/record-verified-backup.mjs <bundle-directory> "<label>"` with the receiving workspace's `DATABASE_URL`. The verifier checks the manifest and contents before recording record counts and the manifest SHA-256. Add `--restore-drill` with the existing disposable PostgreSQL fixture configured to exercise a restore and record its successful completion time. A failed check produces no receipt. The web route accepts reads only.
