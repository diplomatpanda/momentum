# M20-02 bounded restore preflight

The first M20-02 slice consumes the schema-version 2 extension bundle only
after `validateBundle` succeeds.
`node scripts/m20-restore.mjs --dry-run --bundle <bundle>` performs a
credential-free preflight and reports restore counts, topological insertion
order, and explicit `pending_m24_attachment_contract` entries. It does not
open a database or write attachments.

Database restore is exposed only as `restoreToDisposable({ sandbox,
bundleDirectory, disposable: true })`, where `sandbox` is issued by the
disposable test factory in the same process after migration. The factory keeps
the transaction capability private and issues only an opaque begin/name/nonce
handle after attestation. A raw SQL client, spoofed handle, `DATABASE_URL` fallback, stale nonce, or implicit production
selection is rejected. The attested destination name must use the
`momentum_m20_` fixture prefix; the exact public table inventory and migrations
`0001` through `0017` (or the empty assistant extension `0018`) are checked on
every initial/replay transaction. Canonical
seeded companion identities are checked, grants and unrelated operational
tables, clean M24 asset tables, and clean weekly tables must be empty, and all
product tables must be empty or exactly equal to the bundle for an idempotent
replay.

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
dropped and never written until M24's asset contract is reviewed.

The M13 prerequisite schema has no prerequisite-specific event table or event
payload contract. This slice therefore restores the versioned prerequisite row
(`id`, request, links, removal fields, and timestamps) as the authoritative
history and does not synthesize a `prerequisite_added` event.
