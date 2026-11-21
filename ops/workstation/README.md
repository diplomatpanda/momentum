# On-demand Docker Desktop runner

This Compose file is a workstation transport boundary. The relay owns the
Momentum machine token and outbound LAN connection. Codex and Cursor run in
separate provider containers with separate profile directories and a shared
Unix socket for the local executor protocol. Provider containers join an
internal Docker network. Squid is the only service attached to both that
network and the outbound network, and its allowlist contains only OpenAI,
ChatGPT, and Cursor domains.

Native services are disabled unless `MOMENTUM_NATIVE_EXECUTION=enabled` is set
in the private workstation environment. The image, profile directories,
token file, provider binaries, and Squid image must be selected by immutable
local paths or digest-pinned images. No provider credential belongs in this
repository or in the relay container.

Required private variables are `MOMENTUM_RUNNER_URL`,
`MOMENTUM_WORKSTATION_RUNNER_ID`, `MOMENTUM_RUNNER_TOKEN_FILE`,
`MOMENTUM_RUNNER_CA_FILE`,
`MOMENTUM_VENDOR_IMAGE`, `MOMENTUM_PROXY_IMAGE`,
`MOMENTUM_CODEX_PROFILE_DIR`, and `MOMENTUM_CURSOR_PROFILE_DIR`. Optional
binary paths default to the locations used by the reviewed vendor image.

Review the merged configuration before starting a provider:

```powershell
docker compose -f ops/workstation/compose.native.yaml --profile native config
docker compose -f ops/workstation/compose.native.yaml --profile native up --build relay squid codex-executor
```

The native executor must keep its default disabled state, use the provider
specific socket, refuse a missing or changed model, and terminate its child
process before reporting cleanup. The app does not advertise a provider until
the executor heartbeat has proved those checks.

The relay mounts both provider sockets under separate paths. Each provider
mounts only its own socket and profile. The relay state volume contains only
local fence and transport state. The root CA is mounted read-only and selected
through `MOMENTUM_RUNNER_CA_FILE`.
