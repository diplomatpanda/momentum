# ADR 0018 — Fixture-only M26 preflight plan

Accepted for the M26-02 preparation slice.

`prepareVaultImportPlan` is a library-only boundary between the private M26-01
dry-run report and a future durable import worker. It accepts the exact report
bytes and checksum plus an explicitly approved snapshot identity. It re-reads
the snapshot without writing it, verifies the source fingerprint and every
listed regular file, rejects path escapes, symlink/reparse paths, unintended
hardlinks and read-time mutation, and returns a bounded in-memory plan.

The plan retains raw Markdown only for record-bearing notes and keeps ordered
attachment occurrence evidence. It intentionally has no CLI, database/asset
adapter, import ledger, or output writer. This keeps approval and persistence
out of the preflight contract; a later milestone must define those boundaries
and its retry/ledger semantics before any real vault is eligible.
