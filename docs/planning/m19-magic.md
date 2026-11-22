# M19 — Make Momentum feel magical

## Outcome

Momentum creates small moments of recognition from real work. A relevant source resurfaces with an evidence-based reason, a companion welcomes the owner back with a factual recap, and a completed milestone reveals the trail of decisions and work behind it.

## Work packages

Hideout already shows one Discover item and a milestone trail. Discover stores Keep and Skip decisions, and project checkpoints record factual next steps. Extend these surfaces so a second recommendation feed cannot repeat the same suggestion. [Hideout queries](../../lib/db/hideout.ts) · [Discover decisions](../../lib/db/discover.ts)

1. **M19-01, relevance signals.** Define server-derived signals from shared project, quest, Library, checkpoint, and event records. The first PR creates a reviewable fixture set and explanation strings such as a shared tag, source link, recent decision, or unresolved quest. No inferred personal meaning is presented as fact.
2. **M19-02, timely connections.** Add one optional Hideout or project suggestion with Keep, Open, Snooze, and Dismiss controls. Store a decision and cooldown so the same item does not repeat without new evidence. Depend on M19-01 and existing Discover patterns.
3. **M19-03, companion welcome.** Show a compact return summary using factual checkpoints, recent events, next action, and linked sources. Companion voice is a presentation layer over these records and can be muted. Depend on M12-01 and M19-01.
4. **M19-04, milestone trail.** On genuine milestone completion, show a compact chronological trail of completed quests, decisions, and accepted artifacts. Each entry links to its source record. Depend on M19-01 and M13-01 where dependencies are used.
5. **M19-05, quiet polish.** Test reduced motion, repeated visits, empty evidence, stale data, archive changes, and narrow screens. Depend on all prior slices.

## Interfaces and acceptance

Signals and explanations must be server-derived and retain source IDs. Suggestions are dismissible and never change a project, quest, Library item, or run automatically. Acceptance includes a relevant source with two visible evidence links, a project with no history showing a plain empty state, a muted companion, a dismissed suggestion staying quiet through its cooldown, and a milestone trail whose entries match event history. The exit condition is a factual, optional experience that remains understandable without RPG language.

## Dependencies

M19-01 is the first reviewable task. M12 supplies continuity facts, M13 supplies dependency-aware quest history, M15 and M16 set interaction and friction constraints, and M17 can later use the same signals for assistant proposals.
