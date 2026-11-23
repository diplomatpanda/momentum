# M24 imported gallery recovery

Use `m24.media-portable.v2` for galleries with imported occurrence evidence.
The named profile carries ordered occurrence rows in the manifest and binds
them to the same fingerprint as the canonical note and attachment records.
Each occurrence refers to the original note checksum and version. The profile
preserves raw embed text, explicit metadata, and the fixed positions of missing
or ambiguous references. Resolved entries link to canonical attachments, and
each unique checksum needs only one byte file.

An imported gallery can contain only placeholders. The publisher still requires
explicit note selection and a confined private output. Existing galleries use
the unchanged `m24.media-portable.v1` profile. The generic project exporter
rejects a selection with imported gallery evidence and points operators to the
selected-note profile.

The named restore uses the existing disposable M20 capability and checks the
exact destination migration and table inventory. It validates closure and byte
checksums before writing. The note, attachments, and occurrence rows are restored
in one database transaction under the existing restore lock. Exact replay checks
every occurrence and the published bytes. Conflicting evidence holds the restore
before publication. Generic restores continue to reject destination occurrence
state they cannot reproduce.

Migration `0036_gallery_occurrences` adds empty storage for the release. A
source rollback preserves the database. The previous web release can serve
the upgraded database, and its older project-export script rejects the new
schema. Use the `0036`-aware CLI for portable exports while the migration is
present.

The profile covers one canonical note. A single attachment record linked to
multiple notes or agent artifacts belongs to the separate M20 follow-up.
