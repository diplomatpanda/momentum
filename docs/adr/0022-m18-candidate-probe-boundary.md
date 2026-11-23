# ADR 0022 — M18 candidate probe boundary

## Status

Accepted for M18-03 offline evaluation.

## Decision

Evaluate Hermes Agent `v0.23.1` at official commit
`3b421578588243f920886e6fe79a6faa87ea026e` and Octop `v1.0.3b5` at official
commit `cd17e8d3551a22e6757f11e030879420243c089f` through a deterministic,
in-process protocol fixture. The Hermes Linux/amd64 Docker manifest is pinned
to `sha256:1a355ebc8981a4b72a28f4e47e347ba4f0f172b43dc876e5768d175a07c67b22`;
the Octop wheel is pinned by SHA-256
`e9c27d11508f1f091d84c2edc425cf6dbe943f28eb584c85af74ad24e6203b8e`.
Reuse the accepted M18 fixture roles and report the same lifecycle gates for
each candidate, but keep the probe outside the Momentum adapter registry.

## Rationale

The workstation has Docker tooling, but no completed reviewed candidate runtime
boundary. The digest-pinned Hermes image was attempted but did not finish
pulling (the manifest contains a roughly 1.6 GB compressed layer). Octop's
official wheel requires Python `>=3.12` and many external dependencies.
The initial package smoke used CPython `3.11`. The wheel's `octop run` command failed
under a no-install smoke check at `ModuleNotFoundError: langchain_core`, and
the packaged launcher loads installed plugins with `install_deps=True`. No
dependency installation was attempted because the wheel provides no exact lock
set. A protocol double provides useful, repeatable fixture evidence for input
scoping and reconciliation without fabricating runtime evidence. Reports
therefore use `defer` for both candidates until an operator supplies a completed
exact artifact and passes the disposable-sandbox rehearsal.

For Octop, a checksum-verified official standalone CPython 3.12.13 Linux
artifact and a temporary 206-package hash lock were prepared outside the
workspace. The lock can resolve only when source distributions are allowed;
wheels-only resolution fails at `esdk-obs-python`, required by
`octop-harness[all]`. A throwaway image from cached digest-pinned
`node:24-bookworm` could not receive its temporary build context: BuildKit
cancelled at about 47.5 MB, and subsequent no-mount container commands stopped
receiving a Docker daemon response. No runtime process started, so no vendor
health claim is made.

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
