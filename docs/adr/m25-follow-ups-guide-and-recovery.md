# M25 People follow-ups, Guide consent, and recovery

## Decision

Use the People interaction as the follow-up identity. State changes append a
snapshot and a receipt before updating the current interaction in the same
transaction. The owner reviews the record version and dates. An exact retry
returns the recorded result. A different request against stale evidence asks
for a fresh review. Dated historical snapshots are backfilled separately from
the current projection.

The workspace time zone is America/New_York on Unraid, configured through
\`MOMENTUM_FOLLOW_UP_TIME_ZONE\`. An unconfigured local environment uses UTC.
Dates are civil dates. PostgreSQL evaluates the current day once per command
from the transaction timestamp and the configured time zone. Receipts retain
the calendar date used at admission. The setting applies to People follow-ups.

The Movement Guide can receive selected summaries from one person after the
owner enables \`read_people\` and reviews the exact text for the destination.
The server binds the selection to current evidence and the worker rechecks it
at dispatch. It does not add a retrieval tool to an active run. A new Guide
request needs its own selection, including requests made after an earlier
result. Contact channels in People remain separate from the selection. The
review step matters because a summary may contain sensitive free text.

Use a separate named recovery profile for People. Its selection bounds the
people, linked work, and source evidence. Structured contacts require a
separate choice. Use the existing private export and attested disposable
restore contract. Recovery checks the original action snapshots and receipts.
During recovery the latest interaction is already loaded, so receipt inserts
validate against the restored versions and recorded calendar date. This
transaction uses a dedicated writer marker. The app uses the normal live
writer, validates the current calendar date, and requires the projection to
match the expected version.

## Compatibility

The pre-M25 image can read the upgraded schema and make routine
interaction metadata edits. A legacy dated create or follow-up state change
is fenced because the old image cannot write the updated state and snapshot
invariants. Roll back the image while retaining the additive schema and the
action history. The forward writer resumes follow-up actions after recovery.

Existing portable profiles keep their own row shapes and schema fingerprints.
Recovery supports validated earlier shapes through the established
disposable-destination checks. Review synthetic M26 mapping separately from
recovery. Identity ambiguity remains unresolved until the owner decides.
