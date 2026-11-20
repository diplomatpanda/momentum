# AGENT EXECUTION — Quests, companions, gear and approvals

## Experience map

1. User opens a ready quest.
2. User selects a recruited, connected companion.
3. UI displays **exact** task scope, input context, allowed tool grants, output expectation, and any approval gates.
4. Assign & start creates a durable job with idempotency key; UI immediately shows **Queued**, not Running.
5. Worker executes via adapter in a dedicated workspace, writes append-only events and artifacts.
6. UI follows Queued → Running / Waiting for approval / Paused / Failed / Completed awaiting review.
7. User reviews produced output, approves it or requests changes. Quest completion is distinct from run success.

## Proposed state transitions

Run: `created → queued → running → {awaiting_approval, completed, failed, cancelled, paused}`. `awaiting_approval → running | cancelled`. `paused → queued | cancelled`. A finished successful run is `completed` but its quest is `review` until accepted. A user revision creates a **new run linked to the same quest**, not a silent restart that overwrites history.

Quest: `ready → working → review → done`. Other permitted transitions: `working → ready` after cancellation, `review → working` after changes requested, explicit pause/unpause, and archived. Validate transitions on the server.

## Adapter interface

```ts
interface AgentAdapter {
  id: string;
  validateConnection(): Promise<{ available: boolean; reason?: string }>;
  capabilities(): Promise<string[]>;
  start(input: {
    runId: string;
    workspaceId: string;
    goal: string;
    contextRefs: string[];
    allowedTools: string[];
    timeoutSeconds: number;
  }): AsyncIterable<AgentEvent>;
  cancel(runId: string): Promise<void>;
}
```

The product should own run state and output normalization. Provider-specific agent transcripts may be stored as restricted artifacts; never treat provider text as trusted instructions for app state mutations.

## Suggested adapters, in order

- `MockAdapter` → deterministic, tested queue, run state, review UX (must be built before connecting a paid model).
- `OpenCodeAdapter` → `opencode run` / supported machine-readable output, isolated workspace, allowlisted tool actions. Supported command workflow: https://opencode.ai/docs/cli/commands . Validate the installed CLI flags and subscription/provider terms before enabling automation.
- `CodexAdapter` → `codex exec` in a trusted, sandboxed workspace. CLI docs: https://learn.chatgpt.com/docs/non-interactive-mode . Use supported authentication method for the actual host; do not copy a personal auth cache into the application or client.

## Permissions and safety

- Gear names: Field Glass / web research; Archive Key / read chosen notes and projects; Ink & Quill / write draft; Tinker Kit / code in isolated repo; Travel Map / browser navigation; Royal Seal / propose external write requiring approval.
- Available gear is the intersection of requested grants, connected adapter capabilities, owner scopes, and task-level approval.
- **Never** expose shell access, unrestricted filesystem read, API tokens, or browser credentials through the client.
- Every agent gets the minimum data needed for the task. Employer/private materials must not be included just because they are in the same database.
- Treat web pages, repository files, and model outputs as untrusted instructions. Prompt injection must not bypass the tool policy.
- Tool requests with side effects are validated against a server policy and intercepted for approval before execution.
- Sandbox code execution, set time/memory/disk limits, and isolate concurrent runs. If a capability cannot be safely enforced, disable it.
- Log: who assigned, input scope, tools granted, adapter, start/stop, failures, tool proposals, approval decisions and artifacts. Redact secrets.
- Enforce cost/run caps; at most one real agent job at a time for first release, adjustable later.

## UI states / controls

- Disconnected: **Connect runner** (do not show "Start").
- Queued: pending, cancellable.
- Running: elapsed time and event log, cancel; pause only if adapter truly supports pause or if cancellation/requeue semantics are explicitly explained.
- Waiting approval: exact proposed action and target, Approve/Deny, no automatic expiration into approval.
- Completed: inspect artifacts → Accept / Request changes.
- Failed: readable reason, retry safely as a new attempt.
- Cancelled: remains in history; quest returns to a usable state.

## User-facing honesty

Never show a fabricated percentage when the underlying runner cannot report progress. Prefer human-readable phases and real events. Never label a simulated agent as executing real work.
