# ADR — Movement Review portability and recovery

Status: accepted

## Context

Movement Review is an ordered, owner-local queue copied from an immutable
source. Its item position, source checksum/version, decision receipts, expiry
state, conversions, and review-only assistant turns are product history. A
generic workspace export must not silently omit those records, while existing
M20 and accepted-vault bundles must remain readable after the Movement Review
migrations are promoted.

## Decision

Movement Review uses an opt-in M20 profile group, `momentum.movement-review`,
with recovery profile version 2. A selection containing `reviewItemIds` or
`reviewSourceIds` activates the group. It allowlists the source, item, action
receipt, conversion, and assistant-turn tables and walks their canonical
content, target, assistant-request, and run references. Composite source
references use `(owner_key, source_id, source_checksum, source_version)` so an
imported source cannot be replaced by a same-named file.

The default M20 profile remains version 1 with its existing hash and does not
claim to contain Movement Review data. This preserves old M20 and accepted
vault bundles. Bundles from the schema ledger immediately before migrations
0042 and 0043 remain valid; a bundle containing Movement Review records must
declare the version-2 profile. Restore always verifies the current target
ledger and uses the normal disposable-database fence, so a previous image is
read-compatible but cannot receive new review rows unless its schema includes
the two migrations.

The portable profile is the product-level recovery contract. The operational
backup remains the PostgreSQL `pg_dump` custom archive used by the deployment
runbook. A synthetic `pg_dump`/`pg_restore` proof is available only when
`MOMENTUM_M20_PG_ROUNDTRIP=1`, `MOMENTUM_M20_FIXTURE_SERVICE=1`, and
`TEST_DATABASE_URL` point at a disposable fixture service. It never falls back
to `DATABASE_URL` or a live workspace. The proof seeds a review source, item,
decision receipt, and verifies exact values after restore.

The existing M20 CLI needs no new credential-bearing flag. Provide a normal
selection file with one of these explicit roots to opt into the profile:

```json
{"version":1,"reviewItemIds":["<review-item-uuid>"]}
```

or:

```json
{"version":1,"reviewSourceIds":["<review-source-uuid>"]}
```

Use the existing selected-export and `--restore-disposable` workflow and keep
the selection file private:

```text
node scripts/m20-export.mjs --selection <selection.json> \
  --export-root <private-export-root> --out <private-export-root/review> \
  --asset-root <private-asset-root>
node scripts/m20-restore.mjs --restore-disposable --bundle <bundle> \
  --asset-root <private-asset-root>
```

Restore rejects a bundle if its selection asks for review rows but its profile
hash/version does not match.

## Consequences

- Review order and decisions are restored as data, not reconstructed from
  current Library sort order.
- Archive and restore use one transactional transition for the Review content
  version/status/timestamp, review state and `archived_from_state`, and the
  managed collection membership snapshot. Movement actions keep their request
  receipt, item/content version, lock, and retention checks at the entrypoint;
  the Library route keeps its conflict response and legacy member-decision
  fallback. Restoring never rewrites conversion or canonical-source links.
- Review assistant turns remain linked to their canonical request and run;
  credentials and provider runtime fields stay outside the allowlist.
- Legacy bundles are not widened to include newly created review data. Export a
  new version-2 bundle when the selected queue must travel.
- PostgreSQL full backups retain rows that are not selected in a product bundle,
  including archived review rows until the normal retention policy removes
  them. Purge workers must be included in backup/restore drills.

## Adding a future review record

Add its fields and foreign-key/semantic references to
`scripts/m20-profile-review.mjs`, extend the profile version, add a populated
round-trip fixture, and rerun the legacy accepted-import hash test. Never add
secrets, provider payloads, machine paths, or ambient credentials to this
profile.
