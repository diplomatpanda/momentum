# ADR 0016: Bounded disposable portable restore

## Status

Accepted for M20-02 first slice.

## Decision

Portable restore consumes the already validated M20 bundle and inserts only
supported product records into an explicitly named disposable PostgreSQL
database. The destination must be schema-complete, named with the
`momentum_m20_` fixture prefix, and empty of product rows; an exact equal-state
replay is accepted as idempotent. Any unknown or conflicting nonempty state is
rejected before writes. All writes run in one parameterized transaction.

M13 prerequisite links and canonical review `run_events` restore in dependency
order. Companion records match the seeded canonical identity by stable ID and
identity fields; mismatches fail closed. Attachments are validated and reported
as pending M24 work but are not written by this slice.

## Consequences

Dry-run preflight is credential-free and has no database fallback. A failed
insert rolls back the complete transaction, allowing a clean retry. Attachment
media opening and writes remain outside this ADR until M24's reviewed asset
contract exists.
