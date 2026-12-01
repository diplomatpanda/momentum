# 0047. Workspace backup and restore from Settings

## Backup ownership

Settings shows verified backup metadata and queues fixed create and restore
jobs. The web process can submit a request to the host spool and read published
status. The host worker owns backup directories, PostgreSQL administrative
commands, attachment copies, and the persistent Unraid schedule. Backups stay
outside the live database and asset directories.

The private HTTPS proxy authenticates the transport to the backup API. Restore
also requires the operator passphrase and confirmation for the selected backup.
The application compares the passphrase server-side and sends the host only a
validated job and backup ID. The host independently validates each request
before acting. The passphrase and job contents are excluded from operational
logs.

## Verified replacement

A backup pairs a PostgreSQL archive with its managed attachment files and a
manifest of checksums and migrations. The host publishes the pair after
verification. Daily backups retain a rolling set of fourteen verified versions.
Manual and pre-restore versions remain available for operator review.

The host prepares a staging database and attachment directory, checks
compatibility, and creates a verified pre-restore backup before cutover.
Application writers pause during the switch. A durable host journal tracks the
database and file changes so a failure can recover to the pre-restore state.
Production writes resume after the readiness check.

## Device state

The server advances the sync epoch and records a distinct restore generation.
Bootstrap refreshes device snapshots. Queued edits and captures from prior
generations stay visible in device sync controls for reviewed, explicit retry.
The service worker applies the same boundary to background replay.
