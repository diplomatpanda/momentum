# M21 — Improve the shared agent system

## Outcome

Every assignment is understandable before it starts, recoverable when execution is interrupted, and reviewable when a result arrives. Generalist owns new task drafting on OpenCode Go. Historical companion and harness identities remain available in run history. The shared queue and review lifecycle support the other approved workflows.

## Current foundation

Momentum already owns companion profiles, grants, quest scopes, canonical run IDs, native session metadata, a durable queue, normalized events, immutable artifacts, and explicit review. The worker computes effective permissions through [scope assembly](../../worker/scope.ts) and invokes adapters through [live execution](../../worker/live-execution.ts). The existing lifecycle is defined in [Agent execution](../../AGENT_EXECUTION.md).

## Reviewable slices

1. **M21-01 assignment clarity.** Create a preflight read model showing the companion instructions, selected sources and versions, equipped capabilities, effective permissions, adapter features, model metadata, estimated limits, and approval requirements. Make the server recompute this view at assignment time and reject stale or unavailable selections. Store the accepted preflight snapshot with the attempt.
2. **M21-02 run reliability.** Trace the recovery mechanisms separately. Mock advances durable steps under the worker lock. OpenCode uses a scheduled due time and an execution key that fences late results. The workstation path also uses a renewable delivery lease. Test cancellation, timeout, restart and duplicate delivery at each applicable boundary before changing behavior. Show the last confirmed event, why work stopped and the available next action. If a provider's outcome is unknown after lease loss, fence the old attempt and require an explicit retry decision. Never replay a possibly completed external call automatically. Exercise a late result after cancellation and verify that it cannot overwrite the terminal state.
3. **M21-03 result quality.** Link citations to the versions of the sources supplied to the attempt. Distinguish a reference to an authorized source from a verified factual claim. Show prior and revised text with the owner's feedback, and let the owner judge whether the revision addresses it. Keep both artifacts and both review decisions. Acceptance records the decision once.

## Shared contracts and tests

Extend the typed adapter fixtures with preflight, event, cancellation, and artifact assertions. Required scenarios include permission removal before execution preventing the capability, duplicate job delivery producing one result, worker restart preserving one attempt, untrusted source text failing to alter policy, and a revision preserving the original artifact and decision. Unsupported capabilities and disconnected harnesses fail closed. No successful run completes its quest automatically.

### PR1 — artifact-first review validation

The completed quest review keeps the compact status and goal at the top, then
places the durable draft (or the revision feedback plus revised output) before
review decisions. At 320×740 and 393×844, the first draft line must be visible
without scrolling. In a pending revision preview, the lengthy original stays
behind a closed native `details` disclosure; settled runs keep the original
expanded order and normal status disclaimer. The original revision remains
explicitly labeled, with its existing provenance citations, source links,
actions, focus recovery, and review states unchanged. The responsive regression lives in
`tests/revision-review.spec.ts`; run it against the disposable local stack
with `npx playwright test tests/revision-review.spec.ts`.

## Dependencies, acceptance, and first PR

M21-01 depends on the existing registry and policy data. M21-02 can proceed with MockAdapter and should precede new harness adapters. M21-03 feeds M17 assistant review and M18 harness comparison. The first PR is the preflight read model and fixture tests. M21 exits when an owner can inspect an assignment, recover a deliberately interrupted run, compare attempts, trace sources, and accept or revise without hidden side effects.

### Assignment scenario disclosure

The assignment form shows a Scenario choice only when the selected harness
supports the simulated approval checkpoint. Harnesses that support draft work
only submit the existing `draft` value automatically. Switching away from a
harness with simulated approval derives `draft` before preflight, while the
server still validates the submitted scenario and stores it in the accepted
scope. Existing attempts retain their recorded scenario for review and retry.

The assignment form labels simulated runs. Start checks the scope on the server
and queues new assignments in one action. Start is disabled for companions
without effective Draft writing permission. Revision and retry show their scope
for review before starting.

Auto is the default for new task assignments and uses local matching. The
server considers the goal and task title first, followed by task notes and
related titles and tags. Only enabled companions with available runners and
Draft writing are eligible. The [preflight ADR](../adr/0012-quest-assignment-preflight.md)
describes the request boundary.

## Verified release

M21 is complete on the private Unraid deployment at
`b02d9bf8a1e4c3263045b72f3d857879fe7b3df5`. The rollback revision is
`3b7a3bafcbb69aebd472819f0ef2755f6603a619`. The running source and release
marker matched the pin, all seven runtime services were healthy, migrations
completed, and verified HTTPS readiness passed.

- Gitea PRs #41, #45, #47, and #49 delivered preflight, confirmation, recovery,
  and revision review. Operations PR #41 pinned the exact tested source.
- `npm run verify` passed. The Windows integration run passed storage, worker,
  queue, and 288 browser checks. Two browser cases encountered shared trace
  output collisions and one phone offline-copy check timed out. All three
  passed in isolated reruns. The 15 worker-connected browser checks passed
  separately, along with the opt-in simulated review journey. Docker Desktop
  could not start PostgreSQL for the optional Linux repeat. All 68 Unraid
  operations checks and the PostgreSQL backup restore drill passed.
- The deployed Mock workflow saved a confirmed preflight, cancelled a pending
  approval run, retried explicitly, and preserved both drafts through revision
  and acceptance. The cited version and acceptance decision were available
  after reloading. The rehearsal used a disposable companion and synthetic
  workspace data. OpenCode and workstation boundaries were tested with
  credential-free fixtures.
- The [preflight ADR](../adr/0012-quest-assignment-preflight.md) records the
  confirmation and runtime permission boundaries.
