# Planning the next Momentum releases

These briefs start from the M6 release at `f44c9e7`. Treat each exit scenario as a future acceptance test. Use one numbered work package per focused change, splitting a package at its stated first PR when useful. The [roadmap](../../ROADMAP.md) records the release history and milestone outcomes.

## Where to begin

M8 has delivered its audit. M9-01 is next in milestone order. M11-01, M21-01 and the M14-01 synthetic import dry run can start independently.

| Brief | First reviewable task | Dependency or handoff |
| --- | --- | --- |
| [M8 · Vault discovery](m08-vault-discovery.md) | Completed inventory and workflow walkthrough. | Family mappings, the M14 pilot and an additional milestone are ready. |
| [M9 · Performance](m09-performance.md) | Reproduce same-revision API and browser controls on an isolated rehearsal. | Stable controls precede candidate comparisons. Keep the M6 waiver visible until the measurement is qualified. |
| [M10 · Maintainability](m10-maintainability.md) | Characterize the capture outbox failure and retry paths. | Coordinate changes to outbox code with M11. Independent measurements can begin immediately. |
| [M11 · PWA and offline work](m11-offline-work.md) | Exercise the installed capture shell and its update behavior. | Read-only selected work can use today's project and quest data. Reuse M10's retry checks when touching capture. |
| [M12 · Project continuity](m12-project-continuity.md) | Specify and test a factual project overview from current records. | Use current quest eligibility first. M13 extends eligibility with prerequisites. |
| [M13 · Quest planning](m13-quest-planning.md) | Introduce prerequisite links and reject cycles. | Portfolio uses M12's overview. Later M13 slices add routines and batch planning. |
| [M14 · Vault migration](m14-vault-migration.md) | Dry-run an M8 pilot mapping with synthetic sources. | Apply the pilot after its mappings are settled. Broader batches require M20's pilot restore and their own M8 findings. |
| [M15 · UX and accessibility](m15-ux-accessibility.md) | Record the five current journeys at phone and desktop sizes. | Start now, then cover the additional offline and planning states as M11–M13 land. |
| [M16 · Everyday friction](m16-friction.md) | Count actions and screen changes on repeatable journeys. | Use M15's journey evidence. Confirm measurable gains without skipping review or losing context. |
| [M17 · Movement assistant](m17-movement.md) | Trace one synthetic, sourced guide question through an assistant-targeted run. | Use M21 preflight for live guide requests. Coordination consumes M13 breakdown and M21 revision review. |
| [M18 · Harness evaluation](m18-harness-evaluation.md) | Specify identical synthetic research, drafting and planning inputs. | Use the existing registry as the baseline. Candidate qualification draws on M21 reliability and artifact tests. |
| [M19 · Contextual RPG experiences](m19-magic.md) | Pair synthetic project events with explainable, optional suggestions. | Welcome-back and milestone trails consume M12/M13 facts. M15/M16 supply interaction constraints. |
| [M20 · Portability and recovery](m20-portability.md) | Define a readable export and a representative recovery fixture. | Design alongside M8. Prove the restore on the M14 pilot before broader imports. |
| [M21 · Shared agent system](m21-agent-system.md) | Compare the assignment preflight with the worker's actual grants. | Shared work for all companions. M17 owns conversations and proposals. M18 owns harness qualification. |
| [M22 · Weekly shortlist](m22-weekly-shortlist.md) | Model an ordered week with canonical quest references. | Gates the weekly planning cutover. Other migration batches can proceed. |

## Scheduling decisions

[M8's completed audit](../vault-audit/README.md) supplies the inventory, family decisions and a synthetic pilot for M14. Its additional brief is [M22 · Weekly shortlist](m22-weekly-shortlist.md). The first task models a week's ordered quest references. M22 gates switching the weekly planning workflow. Other batches follow their own M14 and M20 checks. The next available milestone ID after this audit is M23.

- **Ready from shipped M6:** measurement, outbox characterization, PWA baselining, the project overview, the current UX audit, synthetic harness fixtures and the agent preflight. Use private rehearsal data or synthetic fixtures as each brief specifies. A performance claim needs a stable control on the same revision and runtime.
- **Ready from M8:** use the pilot family mappings, attachment checks and expected outcomes to rehearse the first batch. Work through the first import and isolated recovery together before widening the batch. The original vault remains the source of recovery throughout.
- **Adding a milestone:** M8 may allocate the next unused ID starting at M22, write its brief and link it here and in the roadmap. Recheck ID uniqueness against main before merging. Name the affected batch and give a testable reason it depends on the new work. A finding can also close with a source-preservation decision or an addition to an existing brief.

## Evidence per future change

Tie results to a source revision and synthetic fixture. UI changes need keyboard and touch coverage, responsive evidence and the relevant failure state. Agent changes need a mock-backed proof of scope and review. Live provider tests use explicit opt-in. Migration and recovery evidence uses aggregate counts, synthetic examples and checksums kept with the owner's private manifest. Publish sanitized decisions in the docs.
