# Retain linked Task archives

## Decision

Tasks keep their reversible archive and restore action in the Tasks workspace. The deployed worker checks for archived Tasks older than 30 days and removes unlinked tasks. Archive age comes from the most recent archive timestamp.

References from canonical sources, linked Library items, prerequisites, agent runs, recurrences, People links, project resume intent, historical Weekly lists, child Tasks, legacy quest groups, receipts, and workflow history protect the Task. Owned quest events and other cascade rows are removed with the Task. The cleanup claims a bounded set of eligible records and rechecks eligibility before deletion. Existing offline feed triggers record the deletion for synchronized devices.

## Operations

The worker can report eligible and protected counts without deleting records using `--task-archive-retention-dry-run`. Set `MOMENTUM_ENABLE_TASK_ARCHIVE_PURGE=1` to enable the daily scheduled job after a verified backup and restore drill. Pausing the job stops future deletions. Recovery of purged Tasks uses the verified backup.
