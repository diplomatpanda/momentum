# Workstation relay

The PC connects outbound to `/api/runner/v1` over trusted private HTTPS.
Momentum retains the canonical queue and checks each run's grant and execution
fence. The relay accepts one enrolled runner ID and machine bearer credential.
The workstation keeps provider sign-ins in separate profiles.

## Runtime status

The Docker image in `ops/workstation` supports relay diagnostics and simulated
execution in a disposable environment. Its default handshake advertises zero
active providers. The native event readers have fixture coverage. The launcher
still needs native process integration and independently verified restricted
profiles to run either provider.

The installed Windows Codex lists `gpt-6-luna` with ChatGPT sign-in. Cursor's
installed CLI reports an authenticated account and returns an empty model
catalog. The pinned Linux CLIs passed isolated startup checks. Verify each
model and its allowance in the isolated profile before a live smoke test.
Use a synthetic draft for each smoke test.

## Relay lifecycle

The worker saves its relay request ID before dispatch. The PC must renew the
eight-second lease while working. Any native executor must terminate its
process tree on lease loss and affirm cleanup using the original lease.
Momentum rejects results after revocation, cancellation, or fence change.
Duplicate events are ignored and terminal results settle one canonical run.
The relay clears the dispatched snapshot on claim. It retains the draft until
the worker commits the canonical result and acknowledges it. The worker can
recover an unacknowledged draft after a restart.

## Isolated fixture setup

Configure the disposable server with `MOMENTUM_WORKSTATION_RUNNER_ID` and
`MOMENTUM_WORKSTATION_RUNNER_TOKEN`. Enable `MOMENTUM_ALLOW_RELAY_FIXTURES=1`
only in rehearsal. Run the image with a read-only filesystem, dropped
capabilities, no mounted workspace, and a read-only machine token file and
public CA certificate. Set `MOMENTUM_RUNNER_URL`,
`MOMENTUM_WORKSTATION_RUNNER_ID`, `MOMENTUM_RUNNER_TOKEN_FILE`, and
`NODE_EXTRA_CA_CERTS` in the container. Use
`MOMENTUM_RELAY_EXECUTION_MODE=fixture` only for simulated execution.

The production stack leaves native enrollment disabled until the workstation
proves model access, sign-in, denied tools and unrelated context, bounded
egress, and cancellation. M7 owns unattended Unraid profiles.
