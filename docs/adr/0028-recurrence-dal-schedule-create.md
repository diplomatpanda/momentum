# ADR 0028 — Owner-confirmed recurrence schedule DAL boundary

Status: accepted for M13. Production activation depends on the portable
recovery and release checks.

## Decision

Keep schedule preview read-only and make recurrence creation one transaction. The
transaction takes the request advisory lock, then locks the pinned owner-scoped
template and optional target project, verifies their supplied versions, inserts
one recurrence, and appends one durable receipt plus `recurrence_created` event.
The owner then reviews one calendar date and explicitly creates its workspace
records, skips it, or changes its effective date.

The receipt hashes the canonical owner/template/target/schedule payload. An exact
request replays the original receipt even after a later schedule or occurrence
edit. A different payload under the same request ID conflicts. Route responses
can also carry the current record for the workspace view.

## Consequences

The civil calculator remains the sole source for normalized schedules and preview
occurrences. The first confirmed action persists a calendar date with its event
and receipt in one transaction. The first event pins the template and target for
that occurrence, so future series edits preserve the meaning of earlier dates.

Generated projects and quests use the existing transaction-local workspace
helpers and remain ordinary workspace records. Rescheduling a materialized
instance uses the existing quest admission lock and checks unresolved runs and
cleanup state. Recurrence dates belong to the occurrence and Portfolio windows
belong to workspace records.

The selected-series profile must restore its canonical graph in an attested
disposable database before the migration is promoted. Additive schema stays in
place during source rollback.
