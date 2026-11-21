# ADR 0008 — Harness-agnostic agent adapters

## Status

Accepted for M4.

## Decision

Momentum owns the companion, quest, scope, permissions, run lifecycle, events,
artifacts, approvals, and review history. A small typed adapter registry connects
that lifecycle to an existing agent harness. Adapter and native session metadata
are immutable per run attempt, while the companion identity remains stable.

The existing PostgreSQL worker and canonical `agent_runs` records remain the
orchestration boundary. MockAdapter stays the default deterministic fixture.
OpenCode 1.19.3 is the first real adapter, using its local structured interface
behind a dedicated runner. M4 passes only selected Library and quest snapshots,
denies tools, runs one job at a time, and fails closed when health, capability,
lease, timeout, or cancellation checks do not hold.

Live approval scenarios are disabled until a harness exposes a safe approval
boundary. M4 adds a Codex compatibility fixture. Live Codex and Cursor
integrations are deferred to M6, where their supported interfaces and
execution boundaries will be verified.
Momentum does not implement a model router, generic harness, autonomous
delegation, or provider-specific subagent loop.

## Security boundary

The runner has no Docker socket, unrelated filesystem mounts, browser
credentials, or access to the private web listener. Any model artifact is
mounted read-only to the inference service. Subscription sessions are not
treated as programmatic authorization. Provider output remains untrusted data.

## Consequences

One companion can use different compatible harnesses across quests without
changing identity or history. Provider-specific features remain explicit in the
registry and unavailable in the UI until the adapter proves they are supported.
Crash recovery can fail a live attempt after confirmed abort without reissuing
an unknown side effect. A manual retry creates a new linked attempt.
