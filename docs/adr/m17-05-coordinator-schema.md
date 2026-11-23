# ADR M17-05 — Held coordinator persistence schema

## Status

Draft, schema/testing only. SQL `held-migrations/0033_m17_coordinator_schema.sql`
is deliberately outside the default migration runner after the currently
checked-in `0027_portfolio`; the authoritative `0028`–`0032` inventory must be
present before any release uses this migration.

## Decision

Extend the existing Movement request/run tables with the narrow coordinator
kind required by the reviewed Mock admission proof:

- `assistant_requests.kind` allows only `guide` or `coordinator`, and every
  request remains Mock-destination. Coordinator scopes are bounded to the
  reviewed fixture shape and revision.
- `agent_runs.run_kind` allows `assistant_coordinator` only with a draft Mock
  run, no quest or Library target, and a coordinator scope. The generated
  request-kind discriminator and composite foreign key reject a coordinator
  run linked to a guide request (or the reverse).
- The coordinator open-run index is separate from the existing guide index;
  guide capacity and queue behavior remain unchanged.
- The existing application-level persistence proof remains authoritative for
  canonical proposal bytes, artifact checksum, replay identity, and event
  payload binding. No production coordinator route, worker, queue admission,
  provider, grant, or proposal apply is enabled here.

The migration does not add a companion identity or new receipt table. It uses
the existing request, run, event, and artifact tables and preserves all legacy
guide target checks and indexes.

## Rollback fence

The forward-safe reader continues to redact coordinator content for an older
runtime. Generic M20 migration and restore paths do not recognize or apply
this held SQL, so an older release cannot accidentally claim coordinator
portability. The dedicated disposable fixture applies the held SQL only for
the schema test and rejects coordinator rows from any future portability path.

## Evidence

The DB fixture applies the held SQL to a real disposable schema without
dynamically dropping or widening constraints. It proves exact replay and
stable artifact tamper rejection, plus database rejection of an invalid target,
invalid destination, and cross-kind request/run link. Existing guide fixtures
remain covered by the repository checks.
