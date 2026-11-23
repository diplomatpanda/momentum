# M13-02 recurrence recovery

Migration `0028_recurrence` adds owner-scoped series, occurrences, receipts and
events. Applying it after the gallery migration `0036` keeps both schemas.
The app checks the migration ledger and recurrence tables before serving
recurrence routes. The previous web image can serve the retained additive
schema after source rollback.

The owner previews and confirms one date at a time. The first confirmed action
writes the occurrence, event and receipt in one transaction. An occurrence
retains its original date, template pin and target after a later series edit.
Exact request replay returns the original receipt. [Schedule ADR](../adr/0028-recurrence-dal-schedule-create.md)

## Selected-series export

Use the existing non-root M20 `owner-export` package. Provide the series ID,
an existing private output root and a new child directory.

```text
node scripts/m20-export.mjs --recurrence <series-id> --export-root <private-root> --out <bundle-directory>
node scripts/m20-restore.mjs --recurrence --bundle <bundle-directory> --dry-run
```

The named bundle checksums its versioned records, including historical template
pins, occurrence history, original command receipts, and the supported canonical
workspace records and source links. Existing output stays in place if the target
name is used again.

The command-line restore validates the bundle. Writing a rehearsal restore
requires the M20 disposable database capability and the exact migration and
table inventory. The transaction restores the source records and compares the
result with the original profile before commit. An exact retry replays. A dirty
destination, conflicting replay, or unsupported reachable state fails closed.

The selected-series profile refuses reachable grouping, prerequisites and agent
runs that require wider M20 support. Complete database backups remain the
operational recovery path. [M20 portability](m20-portability.md)
