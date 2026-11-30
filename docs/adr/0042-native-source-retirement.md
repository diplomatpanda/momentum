# ADR 0042 — Retire the external source-copy runtime

Accepted for native source migration and Movement Review.

Native Library and Review records are now the day-to-day source of truth. A
reviewed migration plan carries exact source-relative paths, SHA-256 checksums,
occurrence provenance and attachment references. Referenced evidence is copied
into the native migration destination; files not referenced by the reviewed
plan are copied only to a recovery directory. Dry runs, apply and check use the
same deterministic plan checksum and can be repeated safely.

`native_source_provenance` retains the source path, checksum, occurrence and
reference metadata. `movement_review_sources.native_source_item_id` links a
review source to its native Library record when one exists. For an unlinked reviewed occurrence, the dry run records its prospective Note ID. Apply creates that Note from verified UTF-8 bytes and links every matching occurrence in one database transaction. Review readers read
the stored native text and expose a validated saved URL as a normal link; they
keep the retired archive offline and treat imported content as data.

The former source browser, origin panels and source-import/preview APIs are
retired. Old pages redirect to Library and old APIs return `410 Gone`. The
archive publication scripts and historical migration ledgers remain available
for recovery and audit, but are not runtime dependencies.
