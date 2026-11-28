# On-demand Docker Desktop runner

This Compose file is a workstation transport boundary. The relay owns the
Momentum machine token and outbound LAN connection. Codex runs in a separate
container and uses a private Unix socket to talk to the relay. The Codex
container joins an internal Docker network. Squid is its only path to vendor
services.

Native execution defaults to disabled. Build the pinned CLI image on the
x64 Docker Desktop host.

```powershell
docker build -f ops/workstation/vendor.Dockerfile -t local/momentum-native-vendors:m6 .
```

Set `MOMENTUM_VENDOR_IMAGE` to the reviewed image and record its image ID in
the local verification record. Reverify the boundary after any image change.

Required private variables are `MOMENTUM_RUNNER_URL`,
`MOMENTUM_WORKSTATION_RUNNER_ID`, `MOMENTUM_RUNNER_TOKEN_FILE`,
`MOMENTUM_RUNNER_CA_FILE`,
`MOMENTUM_VENDOR_IMAGE`, `MOMENTUM_PROXY_IMAGE`,
`MOMENTUM_CODEX_PROFILE_DIR`, and `MOMENTUM_CODEX_CLI_VERSION`. The
legacy Cursor service also has two Compose interpolation values. Supply an
empty directory for `MOMENTUM_CURSOR_PROFILE_DIR` and a placeholder for
`MOMENTUM_CURSOR_CLI_VERSION`. Start only the named Codex services below.

Review the merged configuration before starting Codex.

```powershell
docker compose -f ops/workstation/compose.native.yaml --profile native config --quiet
```

Use a dedicated profile directory for enrollment. Start the proxy and sign
in through Codex while native execution stays disabled.

```powershell
docker compose -f ops/workstation/compose.native.yaml --profile native up -d squid
docker compose -f ops/workstation/compose.native.yaml --profile native run --rm --no-deps -e CODEX_HOME=/profiles/codex --entrypoint /opt/codex/node_modules/.bin/codex codex-executor login --device-auth
```

Keep `MOMENTUM_CODEX_ALLOWANCE_VERIFIED=0` until you verify included
subscription use. Codex uses Luna 6 and checks the account's remaining included
quota. The web and worker require the enrolled machine ID and verified Codex
version. On Unraid, only the web process receives the machine bearer token.

After verifying the workstation boundary, set
`MOMENTUM_NATIVE_EXECUTION=enabled`, `MOMENTUM_ENABLE_WORKSTATION_NATIVE=1`,
and `MOMENTUM_CODEX_ALLOWANCE_VERIFIED=1` in the reviewed private environment.
Start the on-demand runner.

```powershell
docker compose -f ops/workstation/compose.native.yaml --profile native build relay codex-executor
docker compose -f ops/workstation/compose.native.yaml --profile native up -d squid relay codex-executor
```

Rebuild both images from the server release revision when upgrading. The relay
and executor must support the same protocol before the server offers Codex for
new assignments.

Open a ready quest and check that Codex is available to a companion equipped
for drafting. When finished, let any active attempt settle and stop the relay,
executor and proxy with the same Compose project:

```powershell
docker compose -f ops/workstation/compose.native.yaml --profile native stop relay codex-executor squid
```

The heartbeat expires and Codex becomes unavailable in a fresh assignment
dialog. To renew an expired sign-in, stop Codex, repeat the device sign-in
command above, then verify readiness. The root CA and relay token are mounted
read-only. The relay state volume holds local fence and transport state.
