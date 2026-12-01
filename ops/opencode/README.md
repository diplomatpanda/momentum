# Local OpenCode runner

Add this Compose overlay to the reviewed Momentum stack to enable OpenCode.
Without the overlay the worker still supports local simulation, and assignment
reports that OpenCode is disconnected.

## OpenCode Go option

Use `go.compose.yaml` in place of `compose.yaml` when you want hosted
inference with OpenCode Go and DeepSeek V4.1 Flash. The app remains on the private LAN.
OpenCode Go can require the workspace's Global region for this model. Check
the workspace privacy settings if the catalog lists the model but execution
is rejected.
Choosing **OpenCode Go** sends the companion instructions, quest title, goal,
selected context, and revision feedback to the provider. Existing local
attempts keep their original runner identity.

Set `MOMENTUM_OPENCODE_GO_KEY_FILE` to an absolute, private file on the
Docker host containing the OpenCode Go key. Give the runner's `node` user
(UID 1000) read access to that file, and keep it out of the source tree and
backups containing application data. Only the gateway mounts the key.
The gateway accepts inference for a single model and forwards the
native session header to the documented Go endpoint. It has no generic
proxy route. The gateway caps ordinary drafts at 1,024 output tokens and
reviewed Coordinator proposals at 3,072. Only the adapter's system instruction
selects the Coordinator cap. The runner remains on the internal network.

The runner image includes a reviewed Crew search plugin. It can search the
Library snapshots from one confirmed assignment while built-in tools remain
denied. Instruction, rule, Markdown skill, and text command assets are included
in the Crew instructions.

Go tool mode is off by default. Set `MOMENTUM_ENABLE_OPENCODE_GO_TOOLS=1` on
both the worker and the gateway after qualifying the exact Go configuration
with a synthetic tool round trip. Ordinary OpenCode Go text runs continue to
use the text path. Local mode requires an inference model and chat template
that support function calls.

The connection check verifies the model catalog and transport. A subscription
or quota error during a run fails that attempt. Validate with a synthetic
quest in a disposable stack before changing a managed release.
See the [OpenCode Go guide](https://opencode.ai/docs/console/go/) for quotas
and provider handling of requests.

## Configuration

Set these values in the private operations environment.

| Variable | Value |
| --- | --- |
| `MOMENTUM_SOURCE_DIR` | Absolute path to the checked-out Momentum release |
| `MOMENTUM_MODEL_IMAGE` | Reviewed digest-pinned llama.cpp CPU server image |
| `MOMENTUM_MODEL_FILE` | Absolute path to the reviewed, readable GGUF file |

Preview the merged configuration with `docker compose -f <base> -f <source>/ops/opencode/compose.yaml config`. Check that the base stack puts PostgreSQL and the worker on an internal `database` network. The web service retains the existing LAN binding. Start the reviewed Compose project with the same two files and `up --build -d`.

OpenCode 1.19.3 uses the model registered as `momentum/draft` with a fixed
internal endpoint. The operator chooses and tracks the underlying GGUF file.
The configured alias is the model ID saved on each run. The dedicated runner image
starts with a clean filesystem and uses temporary storage for its own sessions.
Mount the GGUF only into the inference container. Use a model that supports chat
and fits the configured memory and context limits.

## Verify a connection

Open a ready quest and choose **Assign quest**. The execution harness picker
reports OpenCode availability after the worker verifies the pinned runner
version, its dedicated deny-all agent, the configured model, and the inference
server's readiness. If the option remains unavailable, check the Compose
service state, configured model file, and worker heartbeat. Verify the native
server responds to `/global/health` and the model to `/health` from inside the
runner network. The app exposes short diagnostics instead of forwarding raw
server errors.

Enable **Ink & Quill** for the companion. Enable **Archive Key** to select
linked Library items. Preview the selected sources before starting the run.
OpenCode returns draft text for review. Accept the result to complete the
quest, or request changes to save a linked attempt.

## Isolation and limits

The runner network is internal and holds the worker, OpenCode, and the model.
Only the worker also joins the database network. The runner and model publish
no ports, have read-only roots, run as non-root, and have bounded process,
memory, and CPU use. Their application logs are disabled. The runner has no
project mounts, personal configuration, credentials, or Docker socket.

The OpenCode agent denies tools by default. A confirmed assignment can enable
Library search for its native session. The model receives the companion
instructions and scoped task text. Search is limited to that assignment's
selected Library snapshots. Momentum rechecks equipment during execution. Revocation stops the
run and prevents saving a result. Text already delivered to the local model
cannot be recalled. Treat generated text as untrusted during review.

The worker bounds an attempt to two minutes and stores one artifact of up to
64 KiB. After an interrupted lease it tries to retire the native session.
It holds the queue if interruption is unconfirmed. Restore the isolated runner
so cleanup can finish, then retry as a new attempt. No subscription sign-in or
external provider is needed for this configuration.

Drain or resolve live attempts and any pending cleanup before rolling back to
an M3 worker. The migration rejects simulation checkpoints on live attempts.

## Local acceptance test

Use a disposable copy of the stack bound to loopback, with synthetic content.
Set `BASE_URL` to its loopback address and `MOMENTUM_LOCAL_HARNESS_TEST=1`.
Run `npm test -- tests/harness-workflow.spec.ts --project=desktop` to exercise
the real local model, grant enforcement, and cross-device review. The standard
test suite uses mocks or protocol fixtures.

The acceptance run used Qwen2.5-0.5B-Instruct Q4_K_M on the llama.cpp CPU server.
[Qwen GGUF weights](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF) ·
[llama.cpp Docker guide](https://github.com/ggml-org/llama.cpp/blob/master/docs/docker.md)
