# M18-03 candidate qualification probe

Status: bounded offline probe implemented; Hermes and Octop deferred pending an
exact runtime boundary review.

## Pinned candidates

| Candidate | Version | Official source | Reviewed revision | Protocol under test |
| --- | --- | --- | --- | --- |
| Hermes Agent | `0.23.1` | `https://github.com/NousResearch/hermes-agent.git` | `3b421578588243f920886e6fe79a6faa87ea026e` (`3b42157`) | HTTP run lifecycle (`/v1/runs`) |
| Octop | `1.0.3b5` | `https://github.com/TencentCloud/Octop.git` | `cd17e8d3551a22e6757f11e030879420243c089f` (`cd17e8d`) | HTTP authentication plus `/api/agents/:id/chat/ws` WebSocket lifecycle |

The Hermes Linux/amd64 Docker manifest is pinned to
`sha256:1a355ebc8981a4b72a28f4e47e347ba4f0f172b43dc876e5768d175a07c67b22`.
The official Octop wheel was fetched to a disposable temp directory for
metadata inspection and hashed
`e9c27d11508f1f091d84c2edc425cf6dbe943f28eb584c85af74ad24e6203b8e`.
Its entry point is `octop = octop.cli.main:cli`; the supported server command
is `octop run`, and the liveness endpoint is `GET /api/health`. The wheel's
dependency metadata specifies Python `>=3.12` and lower bounds only (no lock
file or exact dependency pins).

The source revisions are immutable pins obtained from the official release
tags. No candidate source, binary, image, credentials, model, or provider
configuration is tracked in this repository.

## Probe boundary

`scripts/m18-candidate-probe.mjs` uses the accepted `M18-01-fixture-v1`
research, drafting, and planning inputs and a deterministic in-process local
model/protocol double. It validates the ordinary lifecycle surface needed by
M18-03: source selection, deny-all tools, loopback-only networking,
private-sandbox declaration, native-session separation, observable events,
artifact creation, cancellation acknowledgement and cleanup, restart
reconciliation, duplicate create idempotency, and stable terminal state.

The probe intentionally does not:

- register an adapter or change the production harness registry;
- launch Hermes or Octop, pull images, install packages, or contact a model;
- open a network listener, mount the Momentum workspace, read user data, or
  load credentials;
- test exploit behavior or grant administrative, browser, filesystem, or
  external-action capabilities.

The generated report is redacted to role/run hashes, bounded metadata, check
results, and synthetic artifact text. It labels all lifecycle results
`evidenceKind: fixture-only`; they are not vendor-runtime claims. Usage is
`unknown` because no model is contacted. The `runtime.status` field remains
`not_launched` until an exact artifact is present and all sandbox gates pass.
`artifactCheck` reports the expected pinned digest, an observed digest only
when the exact digest reference was inspected, and `match`, `mismatch`, or
`unknown`. A mutable version tag alone cannot produce `match`; Octop currently
has no comparable local runtime observation and therefore reports `unknown`.

## Current local evidence and decision

The probe checks the local Docker server and exact candidate image names without
pulling them. A workstation check reported Docker `29.2.0`, but no exact Hermes
`nousresearch/hermes-agent:v0.23.1` or Octop `tencentcloud/octop:v1.0.3b5`
image was present. A digest-pinned Hermes pull was attempted in the disposable
`desktop-linux` context and did not complete; its manifest includes a roughly
1.6 GB compressed layer, and no image was created. Octop's official wheel is
fetchable but declares Python `>=3.12` and a broad dependency graph. The initial package smoke used CPython `3.11`, and no dependency installation was attempted. If the daemon
is unavailable at probe time, the report says so explicitly. Consequently both
candidates remain `defer` for every role. This is a precise evidence gap, not a
claim that either runtime failed its protocol.

| Role | Hermes | Octop |
| --- | --- | --- |
| Research | Deferred pending a complete pinned image and sandbox rehearsal | Deferred pending a runnable pinned environment and sandbox rehearsal |
| Drafting | Deferred pending a complete pinned image and sandbox rehearsal | Deferred pending a runnable pinned environment and sandbox rehearsal |
| Planning | Deferred pending a complete pinned image and sandbox rehearsal | Deferred pending a runnable pinned environment and sandbox rehearsal |

Each role has reproducible lifecycle fixture evidence. Runtime performance and production eligibility require separate verification.

## Octop Python 3.12 staging attempt

The workstation's Python launcher lists 3.12.13, but that runtime is not
available through the default `py -3.12` command. For Linux staging, the
official Astral CPython standalone artifact was selected and checksum-verified:

```text
URL: https://github.com/astral-sh/python-build-standalone/releases/download/20260805/cpython-3.12.13%2B20260805-x86_64-unknown-linux-gnu-install_only.tar.gz
SHA-256: 919043a06d8136147b24077c3bb32ec058e66c586ce5465b0f0eb018f242a655
```

Using `uv pip compile` against the official wheel and target
`x86_64-unknown-linux-gnu` produced a temporary hash-locked resolution of 206
packages when source distributions were allowed, including
`octop-harness==1.0.11` and `esdk-obs-python==3.26.6`. A wheels-only resolution
failed explicitly because `esdk-obs-python>=3.24` has no usable Linux wheel and
is required by `octop-harness[all]`. The lock was kept only in disposable temp
storage; no dependency was installed into the workspace.

A throwaway image was then staged from cached digest-pinned
`node:24-bookworm@sha256:994ed664b2644b1b186516daaa1fb7aa93a1e717da2a0ff17094c765d5dbfde1`.
BuildKit repeatedly cancelled while transferring the temporary context at
about 47.5 MB, before executing any Dockerfile step. A no-mount disposable
container fallback (`docker create` / `docker ps`) then stopped receiving a
Docker daemon response. No Octop process started, no health request was made,
and no dependency install or runtime network access occurred. This is a
workstation staging failure, not a vendor health/protocol result.

As a no-install package smoke check, the wheel was placed on `PYTHONPATH` in a
disposable temp directory. `python -m octop.cli.main --version` returned
`octop v1.0.3b5` under host Python `3.11.7`, but the supported server command
`python -m octop.cli.main run --help` failed before startup with
`ModuleNotFoundError: No module named 'langchain_core'`. The packaged launcher
also calls `OctopServer.start()`, invokes plugin loading with
`install_deps=True`, and writes state below `OCTOP_HOME`; reproducing a server
would therefore require an exact Python 3.12 environment plus resolving the
unlocked dependency graph. No such installation was attempted under the
no-secrets/no-network boundary.

To reproduce the credential-free proof:

```text
npm run test:m18-candidates
npm run worker:build
node scripts/m18-candidate-probe.mjs > m18-candidate-report.json
```

The same offline fixture test is included in `npm run test:worker` with a
Docker-free environment injected, so the standard worker fixture gate does not
require local Docker, network access, or candidate artifacts.

The JSON report must be reviewed before any future runtime rehearsal. A future
rehearsal must provide an exact pinned artifact or checkout, a disposable
private sandbox, a deterministic local model, and separate evidence for
authentication storage, network/filesystem restrictions, event streaming,
cancellation, restart, duplicate delivery, cleanup, and source isolation.
Only a later reviewed decision may add a role-specific capability descriptor;
this slice does not authorize a production adapter.
