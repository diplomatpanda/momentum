# ADR 0014: Movement uses a first-class assistant request target

## Status

Accepted for M17-01.

## Decision

Movement guide questions are durable `assistant_requests` records. Each run
keeps its own attempt `id` and `request_id`, while `agent_runs.assistant_request_id`
links the attempt to the stable logical request. The run target constraint
allows exactly one of quest, Library enrichment, or assistant guide targets.

The first slice uses only the deterministic MockAdapter. Preflight resolves a
bounded selected set of active Library facts and project checkpoints, retaining
their versions and SHA-256 checksums. Dispatch rechecks those records and the
Movement grants before producing a reviewable artifact. Review decisions only
update the run and shared events; they never update quests, projects, or
Library records.

## Consequences

Runs history and `/runs/:id` remain the canonical attempt routes. Live harnesses,
provider calls, and coordinator actions remain follow-up M17 work.
