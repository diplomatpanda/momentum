# On-demand Docker Desktop runner

This Compose file is a workstation transport boundary. The relay owns the
Momentum machine token and outbound LAN connection. Codex and Cursor run in
separate provider containers with separate profile directories and a shared
Unix socket for the local executor protocol. Provider containers join an
internal Docker network. Squid is the only service attached to both that
network and the outbound network, and its allowlist contains only OpenAI,
ChatGPT, and Cursor domains.

Native services default to disabled. Set `MOMENTUM_NATIVE_EXECUTION=enabled`
and `MOMENTUM_ENABLE_WORKSTATION_NATIVE=1` after verifying the workstation
boundary. Keep vendor sign-ins in separate private workstation directories.
Build the pinned CLI image on the x64 Docker Desktop host:

```powershell
docker build -f ops/workstation/vendor.Dockerfile -t local/momentum-native-vendors:m6 .
```

Set `MOMENTUM_VENDOR_IMAGE` to the reviewed image and record its image ID in
the local verification record. Reverify the boundary after any image change.

Required private variables are `MOMENTUM_RUNNER_URL`,
`MOMENTUM_WORKSTATION_RUNNER_ID`, `MOMENTUM_RUNNER_TOKEN_FILE`,
`MOMENTUM_RUNNER_CA_FILE`,
`MOMENTUM_VENDOR_IMAGE`, `MOMENTUM_PROXY_IMAGE`,
`MOMENTUM_CODEX_PROFILE_DIR`, and `MOMENTUM_CURSOR_PROFILE_DIR`. Optional
binary paths default to the locations used by the reviewed vendor image.

Review the merged configuration before starting a provider:

```powershell
docker compose -f ops/workstation/compose.native.yaml --profile native config --quiet
docker compose -f ops/workstation/compose.native.yaml --profile native up --build relay squid codex-executor
```

Use fresh profile directories for enrollment. Sign in using the vendor's
native login on the workstation. Start the proxy and enroll the selected
profile while native execution stays disabled:

```powershell
docker compose -f ops/workstation/compose.native.yaml --profile native up -d squid
docker compose -f ops/workstation/compose.native.yaml --profile native run --rm --no-deps -e CODEX_HOME=/profiles/codex --entrypoint /opt/codex/node_modules/.bin/codex codex-executor login --device-auth
docker compose -f ops/workstation/compose.native.yaml --profile native run --rm --no-deps -e HOME=/profiles/cursor -e NO_OPEN_BROWSER=1 --entrypoint /opt/cursor/agent cursor-executor login
```

Keep the allowance settings at zero until you verify included subscription
use in the account. Each provider has an independent allowance setting and
version pin. Codex uses Luna 6 and checks the account's remaining included
quota. Cursor uses the non-fast `grok-4.7-medium` CLI variant and relies on
the operator's allowance check. Cursor trusts the fresh workspace created by
Momentum with its drafting policy installed. The runner keeps Cursor project
session files in a temporary mount that clears when the container stops.
Run the first synthetic draft in rehearsal
before enabling the corresponding production adapter. The web and worker
require the verified version and the enrolled machine ID. On Unraid, only
the web process receives the machine bearer token.

### Qualify Cursor before sign-in

Run the offline filesystem check in a disposable copy of the executor. Use the exact image built for enrollment. For example, in PowerShell with its image ID in `$cursorImage`, run

```powershell
docker run --rm --network none --read-only --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges:true --pids-limit 64 --cpus 1 --memory 1g --tmpfs /tmp:size=256m,noexec,nosuid,nodev --entrypoint node $cursorImage /app/scripts/cursor-sandbox-check.mjs
```

An exit status of zero means the helper initialized and enforced the tested filesystem restrictions. For a guest executor, run the same Node command as its service identity under the actual service restrictions. Use a fresh synthetic profile for qualification. Record the build identity and outcome. Separately prove the executor's direct network access is denied, approved provider HTTPS works through the proxy, and cancellation terminates the process group.

A sandbox check failure makes Cursor unavailable. Check the helper and the host's ability to create unprivileged user namespaces before retrying sign-in. The [runtime decision](../../docs/adr/0011-cursor-runtime-qualification.md) describes the on-demand Unraid guest fallback.

### Enroll and operate

For a qualified Cursor rehearsal, verify the pinned CLI with `--version`, `status`,
and `models` in the isolated container. Check HTTPS tunneling through Squid
to `api2.cursor.sh` and check DNS and tunnel status for the documented agent
host `api5.cursor.sh`. These checks use no inference.
Before submitting one synthetic draft, confirm the account has included
usage and the owner has approved that attempt. Record the request ID before
submission. Use it to look up the attempt if the response times out.

After verifying the draft in Runs, start an enrolled Docker runner with
`docker compose -f ops/workstation/compose.native.yaml --profile native up -d squid relay cursor-executor`
using the reviewed private environment. To withdraw Cursor, stop
`cursor-executor` with the same Compose project after its active run settles.
Verify that Cursor becomes unavailable in a fresh assignment dialog. To renew
an expired sign-in, stop the executor, repeat the Cursor login command above
in its dedicated profile, then start it and verify the runner status again.

Cursor failures write a local executor diagnostic with the execution phase,
error category, exit code, and signal. Use `docker compose logs cursor-executor`
with the same project and Compose files to read it. A `proxy_denied` or
`connectivity` failure calls for a tunnel check. A `signin`, `quota`, or
`model_mismatch` failure calls for a fresh account and model check. Raw CLI
output and draft content are excluded from these diagnostics.

The relay mounts both provider sockets under separate paths. Each provider
mounts only its own socket and profile. The relay state volume contains only
local fence and transport state. The root CA is mounted read-only and selected
through `MOMENTUM_RUNNER_CA_FILE`.
