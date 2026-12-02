# Retain linked Library archives

## Decision

Settings owns the Archive listing and individual restores. The deployed worker checks for archived Library items older than 30 days and removes unlinked items. Archive age comes from the most recent archive timestamp.

References from saved work, stored attachments, provenance, and workflow history protect the record. The cleanup claims a bounded set of eligible records and rechecks eligibility before deletion. Existing offline feed triggers record the deletion for synchronized devices. Movement Review keeps its separate retention job.

## Operations

The worker can report eligible and protected counts without deleting records. Enable the scheduled job after a verified backup and restore drill. Pausing the job stops future deletions. Recovery of purged records uses the verified backup.
