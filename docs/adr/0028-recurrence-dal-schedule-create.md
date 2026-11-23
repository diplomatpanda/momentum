# ADR 0028 — Owner-confirmed recurrence schedule DAL boundary

Status: proposed for the held M13 recurrence slice.

## Decision

Keep schedule preview read-only and make recurrence creation one transaction. The
transaction takes the request advisory lock, then locks the pinned owner-scoped
template and optional target project, verifies their supplied versions, inserts
one recurrence, and appends one durable receipt plus `recurrence_created` event.
The transaction does not materialize a template, create a quest/project, start a
run, or expose a route.

The receipt hashes the canonical owner/template/target/schedule payload. An exact
request replays the stored recurrence identity; the same request with different
inputs conflicts. Replaying after the recurrence row drifts in version or pinned
schedule also conflicts rather than returning stale identity.

## Consequences

The civil calculator remains the sole source for normalized schedules and preview
occurrences. Skip, reschedule, occurrence creation, and template materialization
remain separate transactions behind the recovery gate.
