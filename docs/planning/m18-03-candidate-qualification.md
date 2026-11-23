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

## Current local evidence and decision

The probe checks the local Docker server and exact candidate image names without
pulling them. A workstation check reported Docker `29.2.0`, but no exact Hermes
`nousresearch/hermes-agent:v0.23.1` or Octop `tencentcloud/octop:v1.0.3b5`
image was present. A digest-pinned Hermes pull was attempted in the disposable
`desktop-linux` context and did not complete; its manifest includes a roughly
1.6 GB compressed layer, and no image was created. Octop's official wheel is
fetchable but declares Python `>=3.12` and a broad dependency graph; this host
has Python `3.11`, and no dependency installation was attempted. If the daemon
is unavailable at probe time, the report says so explicitly. Consequently both
candidates remain `defer` for every role. This is a precise evidence gap, not a
claim that either runtime failed its protocol.

To reproduce the credential-free proof:

```text
npm run test:m18-candidates
npm run worker:build
node scripts/m18-candidate-probe.mjs > m18-candidate-report.json
```

The JSON report must be reviewed before any future runtime rehearsal. A future
rehearsal must provide an exact pinned artifact or checkout, a disposable
private sandbox, a deterministic local model, and separate evidence for
authentication storage, network/filesystem restrictions, event streaming,
cancellation, restart, duplicate delivery, cleanup, and source isolation.
Only a later reviewed decision may add a role-specific capability descriptor;
this slice does not authorize a production adapter.
