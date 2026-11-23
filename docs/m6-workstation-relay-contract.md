# Workstation relay

The PC connects outbound to `/api/runner/v1` over trusted private HTTPS.
Momentum retains the canonical queue and checks each run's grant and execution
fence. The relay accepts one enrolled runner ID and machine bearer credential.
The workstation keeps provider sign-ins in separate profiles.

## Runtime status

The [Docker Desktop workstation guide](../ops/workstation/README.md) covers
the relay, native executors, and restricted provider egress. The default
handshake advertises zero active providers. An enabled executor checks its
profile, model, and version before accepting scoped draft work.

Codex runs on demand. Its executor checks the pinned CLI, ChatGPT sign-in,
model, and included allowance before advertising readiness. The heartbeat
expires if the relay stops, and the executor checks access again at dispatch.

## Relay lifecycle

The worker saves its relay request ID before dispatch. After claiming the
lease, the relay writes the fence to its private state directory and sends
`begin`. A lost claim response before `begin` can be cancelled without waiting
for a subprocess. During execution the relay renews the eight-second lease
every two seconds. The executor has an independent six-second watchdog and
stops its process group on lease loss or socket disconnect. The relay confirms
cleanup against the original fence after the executor reports it is idle.
Momentum rejects results after revocation, cancellation, or fence change.
Duplicate events are ignored and terminal results settle one canonical run.
The relay clears the dispatched snapshot on claim. It retains the draft until
the worker commits the canonical result and acknowledges it. The worker can
recover an unacknowledged draft after a restart. The workstation journal
contains the active fence and provider ID. It is cleared after settlement or
confirmed cleanup. If the executor cannot confirm cleanup, the relay retains
the fence and blocks further dispatch until recovery can confirm it.

## Isolated fixture setup

Configure the disposable server with `MOMENTUM_WORKSTATION_RUNNER_ID` and
`MOMENTUM_WORKSTATION_RUNNER_TOKEN`. Enable `MOMENTUM_ALLOW_RELAY_FIXTURES=1`
only in rehearsal. Run the image with a read-only filesystem, dropped
capabilities, no mounted workspace, and a read-only machine token file and
public CA certificate. Set `MOMENTUM_RUNNER_URL`,
`MOMENTUM_WORKSTATION_RUNNER_ID`, `MOMENTUM_RUNNER_TOKEN_FILE`, and
`NODE_EXTRA_CA_CERTS` in the container. Use
`MOMENTUM_RELAY_EXECUTION_MODE=fixture` only for simulated execution.

For the disposable relay gate, use the fixture runner only: set
`MOMENTUM_ALLOW_RELAY_FIXTURES=1`, register the `fixture` adapter
(`fixture/workstation`, version `fixture-1`), and run
`npm run worker:build && node --test tests/workstation-worker.mjs` with
`TEST_DATABASE_URL` pointing at a disposable PostgreSQL 17 server. Do not set
native execution flags or provider CLI versions for this gate. The suite
creates and drops its own database and does not use provider credentials.

The production stack defaults to disabled enrollment. Enable an on-demand
Codex workstation after verifying model access, sign-in, denied tools and
unrelated context, bounded egress, and cancellation.
