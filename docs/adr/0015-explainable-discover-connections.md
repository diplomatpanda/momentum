# ADR 0015: Explainable Discover connections

## Status

Accepted

## Decision

Momentum serves at most one contextual connection from the existing M19-01
server-derived relevance signals. The Hideout read transaction builds one
canonical snapshot, derives a bounded signal set, and exposes two source
links plus a fixed explanation. Keep, Snooze, and Dismiss decisions are stored
in a separate `discover_relevance_decisions` table keyed by the deterministic
signal ID. Snooze and Dismiss use bounded cooldowns; Keep is permanent for that
signal. Open is a link-only action.

## Consequences

The surface cannot mutate a project, quest, Library item, or run, and new
evidence naturally gets a new signal ID. The decision table requires a schema
migration and the Hideout query returns no card when there is no eligible,
non-cooled signal.
