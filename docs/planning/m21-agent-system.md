# M21 — Improve the shared agent system

## Outcome

Every assignment is understandable before it starts, recoverable when execution is interrupted, and reviewable when a result arrives. Companions retain their identity across harnesses. The shared improvements apply to MockAdapter, OpenCode, Codex, and any future approved adapter without adding a custom harness.

## Current foundation

Momentum already owns companion profiles, grants, quest scopes, canonical run IDs, native session metadata, a durable queue, normalized events, immutable artifacts, and explicit review. The worker computes effective permissions through [scope assembly](../../worker/scope.ts) and invokes adapters through [live execution](../../worker/live-execution.ts). The existing lifecycle is defined in [Agent execution](../../AGENT_EXECUTION.md).

## Reviewable slices

1. **M21-01 assignment clarity.** Create a preflight read model showing the companion instructions, selected sources and versions, equipped capabilities, effective permissions, adapter features, model metadata, estimated limits, and approval requirements. Make the server recompute this view at assignment time and reject stale or unavailable selections. Store the accepted preflight snapshot with the attempt.
2. **M21-02 run reliability.** Trace the recovery mechanisms separately. Mock advances durable steps under the worker lock. OpenCode uses a scheduled due time and an execution key that fences late results. The workstation path also uses a renewable delivery lease. Test cancellation, timeout, restart and duplicate delivery at each applicable boundary before changing behavior. Show the last confirmed event, why work stopped and the available next action. If a provider's outcome is unknown after lease loss, fence the old attempt and require an explicit retry decision. Never replay a possibly completed external call automatically. Exercise a late result after cancellation and verify that it cannot overwrite the terminal state.
3. **M21-03 result quality.** Link citations to the versions of the sources supplied to the attempt. Distinguish a reference to an authorized source from a verified factual claim. Show prior and revised text with the owner's feedback, and let the owner judge whether the revision addresses it. Keep both artifacts and both review decisions. Acceptance records the decision once.

## Shared contracts and tests

Extend the typed adapter fixtures with preflight, event, cancellation, and artifact assertions. Required scenarios include permission removal before execution preventing the capability, duplicate job delivery producing one result, worker restart preserving one attempt, untrusted source text failing to alter policy, and a revision preserving the original artifact and decision. Unsupported capabilities and disconnected harnesses fail closed. No successful run completes its quest automatically.

## Dependencies, acceptance, and first PR

M21-01 depends on the existing registry and policy data. M21-02 can proceed with MockAdapter and should precede new harness adapters. M21-03 feeds M17 assistant review and M18 harness comparison. The first PR is the preflight read model and fixture tests. M21 exits when an owner can inspect an assignment, recover a deliberately interrupted run, compare attempts, trace sources, and accept or revise without hidden side effects.
