# Planning the next Momentum releases

These briefs describe the acceptance criteria and dependencies for each Momentum milestone. The roadmap and release evidence show which work is live. Use one numbered work package per focused change, splitting a package at its stated first PR when useful. The [roadmap](../../ROADMAP.md) records the release history and milestone outcomes.

## Where to begin

The active work includes owner-selected project recovery, generated collections, gallery editing and recovery, People follow-ups, and the vault pilot. Keep independent work moving, then exercise the supported workflows and a clean restore before an owner-approved batch cutover.

| Brief | State or next reviewable task | Dependency or handoff |
| --- | --- | --- |
| [M8 · Vault discovery](m08-vault-discovery.md) | Complete. | The inventory, coverage decisions and synthetic cases guide M22–M26. |
| [M9 · Performance](m09-performance.md) | Complete at the owner's direction. | The controls still exceeded 15% variation. Resume M9-03 when both Unraid controls pass. |
| [M10 · Maintainability](m10-maintainability.md) | Complete. Durable capture and stale review recovery are live. | M11 reuses the capture and update checks. |
| [M11 · PWA and offline work](m11-offline-work.md) | Complete. Selected project and quest copies and the offline reader are live. | M15 and M16 can use the verified offline states. |
| [M12 · Project continuity](m12-project-continuity.md) | Factual project overview and checkpoint conflict recovery are live on private Unraid. | M13 extends the existing quest eligibility with prerequisites. |
| [M13 · Quest planning](m13-quest-planning.md) | Complete. Dependencies, grouping, reviewed templates, one-date recurrence and Portfolio are live. | M17 can use the checked quest breakdown and M20 can reuse the selected-series recovery proof. |
| [M15 · UX and accessibility](m15-ux-accessibility.md) | Complete. Core journey and accessibility evidence is available. | Reuse its measured journeys for M16 and later interface work. |
| [M16 · Everyday friction](m16-friction.md) | Complete. Faster capture, resume, and review are live. | Preserve Undo, canonical context, and explicit review. |
| [M17 · Movement assistant](m17-movement.md) | Complete. Guide, written Briefing, and reviewed Coordinator are live on Unraid. | M18 owns additional harness qualification. |
| [M18 · Harness evaluation](m18-harness-evaluation.md) | Fixture evaluation complete. Hermes and Octop runtime qualification is deferred. | Reuse the role-matched fixture evidence for any separately approved qualification. |
| [M19 · Contextual RPG experiences](m19-magic.md) | Complete. Factual suggestions, return summaries, trails, and quiet states are live. | Use the checked M12/M13 facts and interaction evidence. |
| [M20 · Portability and recovery](m20-portability.md) | Advance owner-selected export and a clean representative restore. | Prove recovery of the M26 pilot before a broader batch. |
| [M21 · Shared agent system](m21-agent-system.md) | Complete. Assignment preflight, run recovery, and revision comparison are live. | M17 consumes the shared preflight and review flows. M18 owns harness qualification. |
| [M22 · Weekly shortlist](m22-weekly-shortlist.md) | Complete. Weekly selection, ordering, and carry-forward are live. | Weekly migration remains subject to the M26 batch acceptance process. |
| [M23 · Linked notes, memory, and review collections](m23-linked-notes-and-collections.md) | Complete. Note links, Memories, and manual and generated collections are live. | Selected collection recovery is verified. Approved vault batches remain M26 work. |
| [M24 · Media library and galleries](m24-media-galleries.md) | Complete. Ordered galleries, portable recovery, and verified downloads up to 128 MiB are live. | M26 uses the format review and effective limit for each approved batch. |
| [M25 · People and relationships](m25-people-and-relationships.md) | Complete on Unraid. Follow-up actions, explicit Guide permission, and selected People history restore passed. | Use the verified People mapping in an M26 read-only vault preview. |
| [M26 · Vault migration](m26-vault-migration.md) | The synthetic dry run and durable ledger are live. | Prove canonical apply, rollback, and clean pilot recovery before a wider batch. |
| [M27 · Code quality and agent maintainability](m27-maintainability.md) | Complete. The maintainer guide and verification commands are available. | Use the shared API and database seams for future changes. |

## Scheduling decisions

[M8's audit](../vault-audit/README.md) supplies the verified inventory and a baseline synthetic pilot. Its coverage matrix adds acceptance cases for M22–M25 and names the affected batches. M26 is the staged migration previously labeled M14. Reserve M14 for historical references.

- **Ready from shipped M6:** measurement, outbox characterization, PWA baselining, the current UX audit, and synthetic harness fixtures. Use private rehearsal data or synthetic fixtures as each brief specifies. A performance claim needs a stable control on the same revision and runtime.
- Rehearse identities, links and attachment checks with the baseline pilot. Add the expanded cases before switching their workflows. Prove isolated recovery before widening batches.
- Use the next unused ID for new milestones and link the brief here and in the roadmap. Recheck ID uniqueness against main before merging. Name the affected batch and the testable reason it depends on the new work. A finding can also close with a source-preservation decision or an addition to an existing brief.

## Evidence per future change

Tie results to a source revision and synthetic fixture. UI changes need keyboard and touch coverage, responsive evidence and the relevant failure state. Agent changes need a mock-backed proof of scope and review. Live provider tests use explicit opt-in. Migration and recovery evidence uses aggregate counts, synthetic examples and checksums kept with the owner's private manifest. Publish sanitized decisions in the docs.
