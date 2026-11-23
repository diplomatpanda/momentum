# M18-03 candidate qualification probe

Status: bounded offline probe implemented; Hermes and Octop deferred pending an
exact runtime boundary review.

## Pinned candidates

| Candidate | Version | Official source | Reviewed revision | Protocol under test |
| --- | --- | --- | --- | --- |
| Hermes Agent | `0.23.1` | `https://github.com/NousResearch/hermes-agent.git` | `3b421578588243f920886e6fe79a6faa87ea026e` (`3b42157`) | HTTP run lifecycle (`/v1/runs`) |
| Octop | `1.0.3b5` | `https://github.com/TencentCloud/Octop.git` | `cd17e8d3551a22e6757f11e030879420243c089f` (`cd17e8d`) | HTTP authentication plus `/api/agents/:id/chat/ws` WebSocket lifecycle |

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
results, and synthetic artifact text. Usage is `unknown` because no model is
contacted. A passing fixture check is not runtime qualification evidence.

## Current local evidence and decision

The probe checks the local Docker server and exact candidate image names without
pulling them. A workstation check reported Docker `29.2.0`, but no exact Hermes
`nousresearch/hermes-agent:v0.23.1` or Octop `tencentcloud/octop:v1.0.3b5`
image was present. If the daemon is unavailable at probe time, the report says
so explicitly. Consequently both candidates remain `defer` for every role.
This is a precise evidence gap, not a claim that either runtime failed its
protocol.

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
