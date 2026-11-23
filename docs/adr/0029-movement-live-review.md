# ADR 0029 — Reviewed Movement requests use the existing execution queue

## Context

Movement already has an owner-scoped identity, Guide history, and a local
factual briefing. The held Coordinator fixtures prove proposal validation and
receipts with synthetic data. The live modes need a shared execution and review
path that fits the existing single-worker policy and source rollback.

## Decision

Use the existing Movement identity, durable assistant requests and runs,
worker leases, and isolated OpenCode adapter. Give live Guide, written Briefing,
and Coordinator explicit run kinds. The legacy Guide kind preserves mock
history and the rollback runtime treats the three new kinds as unsupported.

The owner reviews the destination, goal, and bounded source snapshot before
submitting. The worker verifies the saved scope, source versions and checksums,
adapter identity, and required grants before using the snapshot. OpenCode
receives only the reviewed text. The runner denies tools. The factual Hideout
briefing still reads local records, and reading a saved written briefing never
sends a new request.

Coordinator output is a typed, immutable draft. Owner edits append a new
version. Selection preview, acceptance, and apply use distinct commands. Apply
locks the reviewed graph and calls the existing workspace policy in one
transaction with its receipt. A recommendation grants no permissions. Assignment
uses the normal run preflight.

## Release and recovery

Enable new sends with the non-secret `MOMENTUM_ENABLE_MOVEMENT_LIVE=1` after
the schema, isolated runner and release rehearsal pass. Draining work before a
release includes the worker and any enrolled workstation relay. During a source
rollback, keep the additive schema and leave the previous worker paused while
any newer active run or native cleanup fence remains.

The operational PostgreSQL restore drill covers the complete records.
M20 selected profiles refuse reachable Movement history they cannot preserve.
