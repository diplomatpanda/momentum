# Planning the next Momentum releases

These briefs start from the M6 release at `f44c9e7`. Treat each exit scenario as a future acceptance test. Use one numbered work package per focused change, splitting a package at its stated first PR when useful. The [roadmap](../../ROADMAP.md) records the release history and milestone outcomes.

## Where to begin

M8 delivered its verified inventory and synthetic handoff. M9 delivered its benchmark tooling and Unraid evidence. M27 delivered shared maintenance and verification. M10 shipped capture recovery and stale review handling. M11 shipped read-only offline copies of selected work. M12 shipped the factual project overview and checkpoint conflict recovery. M13 can extend quest eligibility with prerequisites. M21 shipped assignment preflight, run recovery, and revision comparison. The M26-01 synthetic import dry run can start independently.

| Brief | First reviewable task | Dependency or handoff |
| --- | --- | --- |
| [M8 · Vault discovery](m08-vault-discovery.md) | Complete. | The inventory, coverage decisions and synthetic cases guide M22–M26. |
| [M9 · Performance](m09-performance.md) | Complete at the owner's direction. | The controls still exceeded 15% variation. Resume M9-03 when both Unraid controls pass. |
| [M10 · Maintainability](m10-maintainability.md) | Complete. Durable capture and stale review recovery are live. | M11 reuses the capture and update checks. |
| [M11 · PWA and offline work](m11-offline-work.md) | Complete. Selected project and quest copies and the offline reader are live. | M15 and M16 can use the verified offline states. |
| [M12 · Project continuity](m12-project-continuity.md) | Factual project overview and checkpoint conflict recovery are live on private Unraid. | M13 extends the existing quest eligibility with prerequisites. |
| [M13 · Quest planning](m13-quest-planning.md) | Introduce prerequisite links and reject cycles. | Portfolio uses M12's overview. Later M13 slices add routines and batch planning. |
| [M15 · UX and accessibility](m15-ux-accessibility.md) | Baseline, fixes for shipped journeys, and responsive checks are available. | Verify M13-01 prerequisites, TalkBack and NVDA, and the release before closeout. |
| [M16 · Everyday friction](m16-friction.md) | Count actions and screen changes on repeatable journeys. | Use M15's journey evidence. Confirm measurable gains without skipping review or losing context. |
| [M17 · Movement assistant](m17-movement.md) | Trace one synthetic, sourced guide question through an assistant-targeted run. | Use M21 preflight for live guide requests. Coordination consumes M13 breakdown and M21 revision review. |
| [M18 · Harness evaluation](m18-harness-evaluation.md) | Specify identical synthetic research, drafting and planning inputs. | Use the existing registry as the baseline. Candidate qualification draws on M21 reliability and artifact tests. |
| [M19 · Contextual RPG experiences](m19-magic.md) | Pair synthetic project events with explainable, optional suggestions. | Welcome-back and milestone trails consume M12/M13 facts. M15/M16 supply interaction constraints. |
| [M20 · Portability and recovery](m20-portability.md) | Define a readable export and a representative recovery fixture. | Design alongside M8. Prove the restore on the M26 pilot before broader imports. |
| [M21 · Shared agent system](m21-agent-system.md) | Complete. Assignment preflight, run recovery, and revision comparison are live. | M17 consumes the shared preflight and review flows. M18 owns harness qualification. |
| [M22 · Weekly shortlist](m22-weekly-shortlist.md) | Complete. Weekly selection, ordering, and carry-forward are live. | Weekly migration remains subject to the M26 batch acceptance process. |
| [M23 · Linked notes, memory, and review collections](m23-linked-notes-and-collections.md) | Prove stable navigation between synthetic notes. | Supplies canonical relationships and collection behavior for the relevant M26 batches. |
| [M24 · Media library and galleries](m24-media-galleries.md) | Establish the media record and original-file contract with synthetic images. | M26 imports through this storage contract. M20 exercises gallery recovery. |
| [M25 · People and relationships](m25-people-and-relationships.md) | Model two similar names with distinct identities and source links. | Contact batches require identity checks and follow-up workflow evidence. |
| [M26 · Vault migration](m26-vault-migration.md) | Dry-run the baseline pilot and add cases from the M8 matrix. | Each workflow must pass its own checks. Broader batches also require M20's pilot restore. |
| [M27 · Code quality and agent maintainability](m27-maintainability.md) | Complete. The maintainer guide and verification commands are available. | Use the shared API and database seams for future changes. |

## Scheduling decisions

[M8's audit](../vault-audit/README.md) supplies the verified inventory and a baseline synthetic pilot. Its coverage matrix adds acceptance cases for M22–M25 and names the affected batches. M26 is the staged migration previously labeled M14. Reserve M14 for historical references.

- **Ready from shipped M6:** measurement, outbox characterization, PWA baselining, the current UX audit, and synthetic harness fixtures. Use private rehearsal data or synthetic fixtures as each brief specifies. A performance claim needs a stable control on the same revision and runtime.
- Rehearse identities, links and attachment checks with the baseline pilot. Add the expanded cases before switching their workflows. Prove isolated recovery before widening batches.
- Use the next unused ID for new milestones and link the brief here and in the roadmap. Recheck ID uniqueness against main before merging. Name the affected batch and the testable reason it depends on the new work. A finding can also close with a source-preservation decision or an addition to an existing brief.

## Evidence per future change

Tie results to a source revision and synthetic fixture. UI changes need keyboard and touch coverage, responsive evidence and the relevant failure state. Agent changes need a mock-backed proof of scope and review. Live provider tests use explicit opt-in. Migration and recovery evidence uses aggregate counts, synthetic examples and checksums kept with the owner's private manifest. Publish sanitized decisions in the docs.
