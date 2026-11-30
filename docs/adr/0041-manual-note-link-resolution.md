# ADR 0041 — Undo for manual note-link resolution

Accepted for the Library note-link review.

An explicit owner decision can connect an unresolved or ambiguous reference
to an active canonical Library item. The write checks the relation version and
the source occurrence before updating the existing note graph. The authored
reference and source content remain intact.

Migration 0058 adds a separate PostgreSQL table for the previous target,
candidate list, and anchor status. Storing the receipt separately preserves
the canonical relation format used by import proofs. A matching version and
source occurrence are required to Undo, and succeeding writes retire the
receipt. The resolution and its receipt change in the same transaction.

Full database recovery preserves the receipts. Existing selected bundles
remain readable with the additive migration.
