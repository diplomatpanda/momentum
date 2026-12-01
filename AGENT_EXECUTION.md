# Agent execution

Open **Crew → Prompts** to edit the shared task delegation template. Open a Crew profile to edit its prompt override, assets, runner, and permissions.

Open a ready task or a recruited companion's profile. Review the companion
choice and the goal, which starts with the task title. A new assignment uses the companion's saved harness,
the intersection of its grants and the harness's draft-writing capabilities,
and an empty optional source selection. Review task notes and parent context
before selecting **Start**. Run details show the harness, effective grants,
and confirmed inputs. Auto matches task context with eligible companion specialties on the
server without a model call. Matching context guides selection only. The
selected companion's saved harness and the usual draft scope govern execution.

The worker claims a queued attempt. A successful run saves its output and
moves the quest to Review. Accepting the output finishes the quest. Project
activity links to the accepted artifact, and the quest retains its canonical
Library reference. A revision or retry creates a linked attempt with its own
review and artifact.

## Shared run lifecycle

- **Queued** means the assignment is saved and awaiting the worker.
- **Running** begins when the worker claims the attempt. OpenCode phase
  events come from its native status and final assistant response.
- **Awaiting approval** records a demo proposal in the local simulation.
  Approve or Deny records an explicit decision. OpenCode has no available
  tool approval workflow in M4.
- **Completed awaiting review** means one artifact is stored. Acceptance,
  request for revision, and discard are separate review decisions.
- **Blocked** records an unavailable runner, denied scope, or an interruption
  that the worker could not confirm.
- **Failed** or **Cancelled** records the outcome and keeps the history
  available for a manual retry.

Movement uses the same live leases and one-attempt execution budget. Its
requests target the Movement identity, with separate run kinds for the Guide,
written Briefing, and Coordinator. An answer or written briefing only changes
its own review state. The Coordinator requires an explicit selection preview,
acceptance, and apply command before it changes workspace records. See the
[review decision](docs/adr/0029-movement-live-review.md).

The server retains a scoped Guide pipeline for Review-item research, with
source/version checks, optional Field Glass web search, bounded run history,
and the normal approval rules. The Review page currently exposes no assistant
card or controls; item reading, text previews, and workspace conversion remain
available there. Any future UI must use the existing scoped API and disclose
external search before dispatch.

## Adapter contract

The [typed worker contract](worker/adapters/contract.ts) defines connection
checks, supported capabilities, native session creation, execution, event
delivery, and cancellation. Adapters may also implement session continuation
or tool approval responses. The registry checks that these methods and their
feature declarations agree. The assignment API uses the worker's fresh
availability snapshot and intersects equipped grants, selected quest scope,
adapter capability declarations, and Momentum's execution policy.

The existing worker and PostgreSQL queue own the attempt. The native ID never
replaces the Momentum run ID. The deterministic [MockAdapter](worker/adapters/mock.ts)
keeps M3 checkpoints and demo approval available. The [OpenCode adapter](worker/adapters/opencode.ts)
uses the pinned 1.19.3 structured serve API. The [runner guide](ops/opencode/README.md)
covers configuration and diagnostics.

## Add a compatible adapter

Implement the contract in `worker/adapters` and register its descriptor and
factory with the worker. Start by declaring only capabilities the runtime can
enforce. Map native events to the shared types and keep only allowlisted metadata.
Store the native session before any request that can start model execution.
Make interruption verifiable and prove behavior with a fixture before adding
the runner to a private deployment. Changes to companion identity, canonical
run IDs, and artifact storage are unnecessary.

Compatibility fixtures reuse the same companion and run schema. M6 adds
the workstation relay adapter for Codex GPT-6 Luna. It requires verified
sign-in, model access, restrictions, and cleanup before it can appear available.
See the [workstation relay guide](docs/m6-workstation-relay-contract.md).

## Execution boundary

Standard draft sessions deny tools. A task assignment that equips the reviewed
Library search tool can search only its confirmed Library snapshots. See the
[Crew assignment decision](docs/adr/0047-crew-assignment-snapshots.md).
The model sees explicit input with source text separated from Crew instructions
and returns a draft for review. General public web search for Review summaries is a
Momentum-owned, bounded read performed by the isolated preview service, only
when Field Glass is granted and the selected scope is one Review item. It
searches through a fixed provider endpoint; it does not give OpenCode raw
network, page-fetch, browser, repository, shell, or write tools. Consequential
action proposals remain unavailable. Search queries and results are public
provider data and must be treated as untrusted.

OpenCode Go uses the same execution contract with a distinct registry entry.
Selecting it authorizes sending the displayed execution context to the hosted
model through the inference gateway. The gateway forwards native session IDs,
allows reviewed read tool history only for a bound session, and keeps the subscription API key out of
OpenCode. Cancellation closes the upstream request. The provider may already
have processed or billed for the data it received.

The worker leases a single live attempt and checks the current grants before
dispatch, during execution, and before saving the result. If the lease
expires, a new worker invalidates the old claim, retires the native session,
and records the interrupted attempt. The worker never resubmits an ambiguous
request. Unconfirmed interruption holds the queue until native cleanup succeeds.
