# ADR 0015: Explainable Discover connections

## Status

Accepted

## Decision

Momentum serves at most one contextual connection from the existing M19-01
server-derived relevance signals. The Hideout read transaction builds one
canonical snapshot, derives a bounded signal set, and renders it in the
existing Hideout Library suggestion slot, so the page does not add a second
suggestion feed. The card exposes two source links plus a fixed explanation.
Keep, Snooze, and Dismiss decisions are stored
in a separate `discover_relevance_decisions` table keyed by local owner and the
deterministic signal ID, with the source-version fingerprint and request
receipt. Snooze and Dismiss use bounded cooldowns; Keep is permanent until
source evidence changes. Open is a link-only action.

## Consequences

The surface cannot mutate a project, quest, Library item, or run, and new
evidence naturally gets a new signal ID. The decision table requires a schema
migration and the Hideout query returns no card when there is no eligible,
non-cooled signal.
