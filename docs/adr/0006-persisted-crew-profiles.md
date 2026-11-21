# ADR 0006: Persisted crew profiles before provider connections

## Decision

Momentum stores the five local companion profiles in PostgreSQL, keyed by a
stable `template_id` and deterministic UUID. `enabled` is the only mutable
M3-01 state; updates use the row `version` for optimistic concurrency.

The live Crew route reads these rows and reports provider connection and
simulation status explicitly. Every seeded profile is disconnected and
simulation is unavailable until the worker/provider milestones add those
capabilities. The existing fixture gallery continues to use its own fixture
data and is not backed by this table.

## Consequences

- Recruitment survives navigation and reload on the private local workspace.
- Sage and Pip can be recruited without implying a provider or worker exists.
- Existing companion art is reused; new templates fall back to an approved
  existing portrait until dedicated art is added.
- Later run/permission tables can reference the stable agent identity without
  changing the shell contract.
