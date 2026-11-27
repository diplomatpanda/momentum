# M17 — Movement, the workspace assistant

## Outcome

The owner can ask Movement for help with current work and receive a source-linked proposal through Momentum’s existing run, artifact, and review lifecycle. Open Movement from Hideout and return to its request history after navigating away.

## Current foundation

The workspace already stores projects, quests, checkpoints, Library references, companions, runs, events, and immutable artifacts. The adapter registry reports current availability and the worker enforces effective permissions. Relevant boundaries are documented in [Agent execution](../../AGENT_EXECUTION.md), [the harness contract](../../worker/adapters/contract.ts), and [the policy module](../../lib/agent-policy.ts).

## Reviewable slices

1. **M17-01 guide.** Add a workspace-guide request that accepts a question and an explicit context set. Assemble only selected project, quest, checkpoint, Library, and run records. Create an ordinary draft run with a stable assistant request ID. Render source references beside the answer, show the disconnected or unavailable state, and let the owner dismiss or save the proposal. The first implementation uses the existing OpenCode or Codex adapter selected through the normal registry.
2. **M17-02 briefing.** Add an optional Hideout briefing that summarizes active work, blockers, pending reviews, and one next action from factual records. Use local facts on open when enabled and generate a new model summary on explicit request. Cache the reviewed result with its source versions and provide refresh and dismiss controls.
3. **M17-03 coordinator.** Let the owner describe a goal and receive a proposed project or quest breakdown, companion assignment, and required equipment. Store the proposal as an artifact. Applying any part requires explicit review and uses existing project, quest, and assignment commands.

## Interfaces and safeguards

Today the database requires each attempt to target a quest or a Library enrichment item. Introduce an assistant request target and run kind, maintain exactly one target per run, and extend admission, worker dispatch, review and Runs history together. Existing attempts must still load after the migration. Give Movement an identity independent of the selected harness. Show the question, selected fields, adapter and destination before sending context. Recheck source versions and grants at dispatch. [Current target constraint](../../migrations/0011_library_enrichment.sql)

For “Where did the garden plan stop?”, cite the selected checkpoint or say the evidence is missing. For “What needs my attention?”, list a pending review once with a link to it. Opening Hideout may show a local factual briefing. A new provider-generated briefing requires confirmation of its scope and destination. For “Plan the next planting”, let the owner edit the proposed quests, apply a subset once, then separately confirm each assignment before starting a run. Approval of a plan alone authorizes no execution.

## Acceptance and first PR

The first PR in M17-01 implements one synthetic guide question through the new target and MockAdapter, including history after reload. Expand to a shipped adapter once M21-01 preflight can display the selected context. M17-03 uses M13-01 for dependency-aware breakdown and M21-03 for revision comparison. Tests cover selected-source-only answers, missing evidence, offline runners, cancellation, stale sources and repeated Apply. Exit when the owner can use all three modes and dismiss or revise a proposal before it changes workspace records. Live provider rehearsal requires separate opt-in.

### M17-02 local briefing release

Release `306c944` serves the factual Hideout briefing on the private deployment.
The disposable browser suite exercised canonical links, empty evidence,
factual refresh and dismissal on phone and desktop. Live Chromium smoke
checks confirmed the briefing opens at 393px and 1440px. Explicitly confirmed
provider summaries and reviewed proposal application remain separate acceptance
work. [Briefing checks](../../tests/m17-briefing.spec.ts)

## Compatibility handoff

The prior-release worker and server intentionally allowlist only `quest` and
`library_enrichment` run kinds after additive migration 0018. They leave
Movement rows untouched and retain a read-only unsupported detail. Once the
M17 branch is merged, extend this allowlist and the readiness schema checks in
the M17 implementation change set; that is a separate next step from this
rollback-compatibility patch.

This M17 runtime change set is that extension: the current worker and readiness
checks recognize `assistant_guide` alongside the two existing run kinds, while
quest assignment and companion-grant commands continue to exclude Movement.
The workstation relay intentionally remains limited to quest and Library
enrichment runs; Movement uses the local MockAdapter boundary in this slice.
Unknown future kinds still take the global active/cleanup fence and remain
read-only in the prior runtime.

### Release and rollback sequencing

For a normal release, stop admission, let queued supported attempts drain or
reach a truthful terminal state, and stop the worker and workstation relay
before applying the additive schema. Start the new runtime only after the
migration and readiness checks pass, then resume the worker and relay.

For an emergency rollback after a newer run kind has been written, first
quiesce the worker and every workstation relay so no provider process can keep
working against a future row. Preserve active fences and inspect them before
starting the prior runtime. The prior worker returns idle while any local run
with an unsupported kind is still `running` or has `cleanup_pending`; it does
not claim the known queue or mutate that row. Resume the prior worker only
after those future rows are terminal or the newer runtime has been restored.

### Forward-compatible reader release

Momentum PR #123 keeps known guide requests visible in Movement. Run
details for future kinds expose a bounded status record and preserve
their stored scopes, events, errors, and artifacts for supported readers.
The release runs app commit `d4f686da3f39d8bb89a3c6f2aab20e9d2c6c99f7` on the existing 0027 schema,
pinned by server_manager PR #57.

The exact release passed both full verification commands on disposable
Unraid with 466 browser, 69 storage, and 31 worker checks. The database
fixture verifies guide history, future-kind metadata, redaction, and
preservation of the underlying artifact.

Live Chromium opened Movement over private HTTP and HTTPS at 393px and
1440px and checked the empty guide-history response. The disposable
fixture supplied a populated history. All seven services were
healthy, the prior Portfolio revision remained available for rollback,
and both backup restore drills passed. The browser smoke was read-only.

At that release, durable Coordinator admission and reviewed proposal
application were still in development.

### Live Movement closeout

The Movement page now receives the selected mode's request history with its
server-rendered workspace. It refreshes that mode's history after switching
modes or submitting a request, while the unqualified requests endpoint keeps
its legacy Guide reader for compatibility with older callers and requests
that have no run yet.

**Complete.** The managed Unraid release on 2026-11-24 UTC runs Momentum
`63e8601f2b3221e23e7d77cc3315d688b074affe`, pinned by the operations
merge `63217f448e4125ed57be29908dd65272ac47d211`. Movement live sends are
enabled for OpenCode Go with DeepSeek V4.1 Flash.

Guide uses the selected context. Briefing keeps the local factual panel
alongside a separately requested written draft. Coordinator supports new
projects and quests, selected text and estimate edits, and prerequisite
additions. Draft edits, selection preview, acceptance, and Apply are separate.

- The exact release tree passed `npm run verify` and
  `npm run verify:integration`. The integration gate included 126 storage,
  39 Movement, 37 worker, and 521 browser checks.
- In the disposable OpenCode Go rehearsal, Guide and Briefing saved verified
  artifacts. Coordinator passed on the separately approved retry after adding
  a Coordinator-specific response budget and safe diagnostics. The review
  applied one synthetic project and replayed the original receipt on retry.
- All seven managed services were healthy. Readiness and live Guide and
  Coordinator preflights passed with migrations 0033 and 0034 present.
  Read-only desktop and phone-sized browser checks passed at 1440px over HTTP
  and at 393px over HTTPS using the verified private Caddy certificate.
- Both production PostgreSQL backup and disposable restore drills passed,
  before and after the release. The previous image remained ready in the
  upgraded-schema rehearsal and honored the newer run cleanup fence.

The [review decision](../adr/0029-movement-live-review.md) describes the
execution and recovery boundaries.
