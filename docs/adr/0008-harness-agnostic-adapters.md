# ADR 0008 — Harness-agnostic agent adapters

## Status

Accepted for M4.

## Decision

Momentum owns the companion, quest, scope, permissions, run lifecycle, events,
artifacts, approvals, and review history. A small typed adapter registry connects
that lifecycle to an existing agent harness. Adapter and native session metadata
are immutable per run attempt, while the companion identity remains stable.

The existing PostgreSQL worker and canonical `agent_runs` records remain the
orchestration boundary. MockAdapter remains the deterministic fixture.
OpenCode 1.19.3 is the first real adapter, using its local structured interface
behind a dedicated runner. M4 passes only selected Library and quest snapshots,
denies tools, runs one job at a time, and fails closed when health, capability,
lease, timeout, or cancellation checks do not hold.

Live approval scenarios are disabled until a harness exposes a safe approval
boundary. M4 adds a Codex compatibility fixture. M6 verifies the Codex
interface and execution boundary for on-demand drafting.
Momentum does not implement a model router, generic harness, autonomous
delegation, or provider-specific subagent loop.

New assignments use the companion's saved default harness. Existing and new
companion profiles start with OpenCode Go. A Crew setting change increments the
companion version so stale preflights are rejected. The owner explicitly starts
each attempt, and its recorded harness remains immutable. See the
[assignment preflight decision](0012-quest-assignment-preflight.md) for the
confirmation flow.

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

## Bounded recovery after interruption

After a worker restart confirms that the native session has stopped, the
worker uses the adapter's read-only recovery operation up to three times. Each read is reserved under the current
execution fence and recorded as a sanitized `harness_recovery_read` event, so
the bound survives another worker restart. A returned draft is settled through
the normal validation and artifact path. A confirmed `null` means the draft is absent
and fails the run immediately. A read exception keeps the run active with the
existing native session and lease fence. The worker schedules another read
until the third attempt, when it fails the run with a specific read error. Cancellation and stale fences always win over recovery results.
