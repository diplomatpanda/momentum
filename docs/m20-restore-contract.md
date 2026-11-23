# M20-02 bounded restore preflight

The first M20-02 slice consumes the schema-version 2 extension bundle only
after `validateBundle` succeeds.
`node scripts/m20-restore.mjs --dry-run --bundle <bundle>` performs a
credential-free preflight and reports restore counts, topological insertion
order, and explicit `pending_m24_attachment_contract` entries. It does not
open a database or write attachments.

Database restore is exposed only as `restoreToDisposable({ sql,
bundleDirectory, destinationName, disposable: true })`. The SQL client is
passed explicitly; no `DATABASE_URL` fallback exists. The destination name must
match the `momentum_m20_` fixture prefix, its required schema must exist, and
all product tables must be empty or exactly equal to the bundle for an
idempotent replay. Companion identity is checked against the canonical seeded
ID and identity fields.

The restore transaction inserts content, projects, milestones, quests,
prerequisites, source links, project events, attempts, review run events, and
artifacts in dependency order. A conflict or constraint failure rolls back the
single transaction. Attachments remain validated and reported, never silently
dropped and never written until M24's asset contract is reviewed.
