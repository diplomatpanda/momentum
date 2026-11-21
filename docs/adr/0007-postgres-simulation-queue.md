# ADR 0007 — Durable simulation queue in PostgreSQL

Accepted for M3-03.

The first agent runner is a deterministic, database-backed simulation. A run,
its append-only events, approval request, and reviewable artifact are persisted
before the worker acknowledges a step. PostgreSQL is the queue and checkpoint
store; there is no in-memory queue and no external side effect.

One worker transaction takes a transaction-scoped advisory lock, updates the
heartbeat, locks the quest, project, and run in that order, then commits one
step. A committed `next_step` is the recovery boundary. If the process stops
after a checkpoint, the next worker process resumes the same run and step;
unique run/artifact constraints and the row version guard prevent duplicate
terminal output. An approval scenario pauses at a persisted approval row until
the command API explicitly requeues its next step.

The worker verifies the selected agent is enabled and that every requested
capability is both granted and permitted by the simulation policy. A policy denial or invalid checkpoint fails the run, closes any pending approval, and records a factual failure. A database error rolls back the current transaction so the next poll can retry from the same checkpoint. Simulation
artifacts are labeled as demo output and carry a SHA-256 checksum.

This boundary intentionally does not implement a real provider adapter,
arbitrary tool execution, authentication, or a public worker endpoint. Those
remain later milestones. The heartbeat is considered fresh for twelve seconds,
matching the one-second loop and health/readiness checks.
