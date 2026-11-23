# M20-02 bounded restore preflight

The first M20-02 slice consumes the schema-version 2 extension bundle only
after `validateBundle` succeeds.
`node scripts/m20-restore.mjs --dry-run --bundle <bundle>` performs a
credential-free preflight and reports restore counts, topological insertion
order, and explicit `pending_m24_attachment_contract` entries. It does not
open a database or write attachments.

Database restore is exposed only as `restoreToDisposable({ sandbox,
bundleDirectory, disposable: true })`, where `sandbox` is issued by the
disposable test factory in the same process after migration. A raw SQL client,
spoofed handle, `DATABASE_URL` fallback, stale nonce, or implicit production
selection is rejected. The attested destination name must use the
`momentum_m20_` fixture prefix; the exact public table inventory and migrations
`0001` through `0015` are checked on every initial/replay transaction. Canonical
seeded companion identities are checked, grants and unrelated operational
tables must be empty, and all product tables must be empty or exactly equal to
the bundle for an idempotent replay.

The restore transaction inserts content, projects, milestones, quests,
prerequisites, source links, project events, attempts, review run events, and
artifacts in dependency order. A conflict or constraint failure rolls back the
single transaction. Attachments remain validated and reported, never silently
dropped and never written until M24's asset contract is reviewed.
