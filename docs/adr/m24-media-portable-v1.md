# ADR: M24 media portable profile v1

Status: implemented for selected-gallery export and disposable recovery

The named profile `m24.media-portable.v1` layers on the existing schema-v3
portable record envelope without changing the generic v1-v3 codec. It keeps the
released record order and canonical JSON/checksum rules, and adds exactly one
profile-only field to each attachment record: `version`, a positive PostgreSQL
`int32` (1 through 2,147,483,647).

This profile selects one canonical owner-local `content_item`. Every included
attachment must have exactly one `{type,id,field}` source reference to that
item. Existing attachment metadata, checksum, byte size, media type, path and
ordering remain unchanged. When fixture bytes are available, the codec checks
their SHA-256 and byte length before producing the projection. The codec
itself does not write or stage bytes; the separate disposable proof below
uses the existing M20 publication primitive.

Attachment record checksums, the records checksum, manifest attachment metadata
and the profile closure fingerprint all cover the versioned attachment record.
Canonical schema-v3 ordering is retained. Tampering with version, source
identity, metadata, bytes, ordering or any covered checksum fails closed.

The first restore proof uses only the existing authorized disposable M20
restore boundary. A small adapter validates this named profile and its source
bytes, creates a temporary frozen-v3 envelope for that boundary, and carries
the profile attachment version into the existing attachment transaction. It
does not expose a production restore route. Generic v1-v3 restores continue
to default attachment versions to `1`.

The restore transaction compares attachment ID, source, order, caption,
checksum, byte size and version before publishing managed bytes. A stale row
or version fails before publication; a published-byte checksum mismatch fails
without changing database rows. Exact replay is accepted only when both the
rows and published bytes are unchanged. Multi-source attachments, richer
profiles, Portfolio or People records, ledger records and production restore
writes remain separate reviewed work.

The read proof uses `readSelectedMediaGallery` with a repeatable-read,
read-only database snapshot. It selects exactly one owner-local Library item,
requires a published ledger row for every attachment, verifies managed bytes
through the existing checksum/path guard, and then feeds only that validated
single-source closure into the named profile. It preserves database version,
gallery position, attachment identity, captions and repeated checksum rows.
The packaged owner CLI requires explicit note selection and checks private
paths and the atomic no-replace prerequisite before opening the database.
Publication rechecks confinement and refuses replacement, including when
another writer creates the destination during the export.
