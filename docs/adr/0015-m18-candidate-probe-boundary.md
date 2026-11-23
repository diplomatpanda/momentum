# ADR 0015 — M18 candidate probe boundary

## Status

Accepted for M18-03 offline evaluation.

## Decision

Evaluate Hermes Agent `v0.23.1` at official commit
`3b421578588243f920886e6fe79a6faa87ea026e` and Octop `v1.0.3b5` at official
commit `cd17e8d3551a22e6757f11e030879420243c089f` through a deterministic,
in-process protocol fixture. Reuse the accepted M18 fixture roles and report
the same lifecycle gates for each candidate, but keep the probe outside the
Momentum adapter registry.

## Rationale

The workstation has Docker tooling, but no reviewed exact candidate image or
secure candidate runtime boundary. A protocol double provides useful, repeatable
evidence for input scoping and reconciliation without fabricating runtime
evidence or installing unreviewed software. Reports therefore use `defer` for
both candidates until an operator supplies an exact pinned artifact and passes
the disposable-sandbox rehearsal.

## Safety constraints

The probe never contacts paid models, accepts credentials, mounts the workspace,
opens a listener, installs candidate dependencies, or enables a production
adapter. It tests only ordinary documented lifecycle operations and defensive
configuration assertions.

## Consequences

M18-03 now has a reproducible fixture/state/reporting path and an explicit
blocked evidence gap. A later runtime qualification remains a separate change
set requiring exact artifact verification, sandbox evidence, and role-specific
approval.
