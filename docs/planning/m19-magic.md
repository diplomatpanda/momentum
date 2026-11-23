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

### M19-01 signal contract

The first slice is a pure, read-only derivation over one canonical snapshot.
The caller injects `asOf` and a non-negative `recentWindowMs`; derivation never
reads the clock, writes storage, or compares titles, notes, bodies, URLs, or
other free-form text. A project is eligible only when its state is `idea`,
`exploring`, or `active` and its `updatedAt` is inside the injected window.
Library evidence must be active and recent. Finished quests, archived or stale
projects, archived or stale Library items, removed prerequisites, and completed
prerequisites are omitted.

The reviewable signal kinds are exact shared tags, exact shared active-project
links, a current project checkpoint, a recent allowlisted project event, an
unresolved quest, and an unsatisfied prerequisite. The checkpoint field
identity is explicit: `checkpoint.nextAction` wins when present, otherwise
`checkpoint.lastDecision`; both are factual fields from the existing project
record. Every returned signal has exactly two distinct evidence references,
using canonical IDs (Library item, project, quest, or event). Signals lacking
two real references are omitted.

Signal IDs are deterministic from `kind`, `qualifier`, and the stable sorted
evidence references. Results are de-duplicated, sorted by that ID, and bounded
to three. The current Discover item, kept items, and skipped items whose
`skippedUntil` is after `asOf` are excluded using the canonical Discover
decision inputs. M19-01 adds no route, mutation, migration, second feed, or
presentation behavior; M19-02 owns consuming these signals.

### M19-02 implementation notes

Hideout now consumes one bounded signal from a repeatable canonical snapshot
and shows its two source links and fixed server-derived explanation in the
existing Hideout Library suggestion slot. It replaces that compact slot while
present, so Hideout still has one suggestion surface; the full Library Discover
surface remains unchanged. Open is a link-only action. Keep records a
permanent signal decision; Snooze records a seven-day cooldown; Dismiss records
a thirty-day cooldown. These decisions are stored separately from Library,
project, quest, and run records, so the surface cannot mutate workspace data.
Decisions are item-scoped for the selected canonical Library source, so
alternate event or checkpoint reasons cannot immediately repeat the same
source. A changed source version produces a new eligible signal while an
unrelated source remains eligible.

#### M19-01 and M19-02 release evidence

Private Unraid release `85b39f4` applied `0022_relevance_suggestions` and
enabled the evidence-linked connection on Hideout. The exact release passed
422 browser checks, 34 storage checks, and 31 worker checks on disposable
Unraid. The [Discover fixtures](../../tests/m19-discover-browser.spec.ts)
verified the evidence links, saved decisions, cooldown, stale evidence,
and the unrelated Library fallback over keyboard and touch.

Read-only live smoke passed on private HTTP and HTTPS at 393px and 1440px.
All seven services were healthy. Backup restore drills passed before and
after deployment. The rollback rehearsal verified that the previous image
could run against 0022 while preserving a disposable Discover decision.

### M19-03 project return

The existing project Resume section presents the saved checkpoint, next
actionable quest, recent recorded events, and up to two active links from the
project’s Library references. Projects without a previous session keep their
plain empty state. The optional companion greeting introduces those existing
facts. Its mute preference is stored in the current browser and applies across
projects. Muting leaves the checkpoint, events, and links visible.

The M19-03 return summary shipped in `306c944`. The disposable PostgreSQL
browser suite verified the recap links and browser-local mute at phone and
desktop widths. [Project-return checks](../../tests/m19-companion-welcome.spec.ts)

### M19-04 and M19-05 release evidence

Private Unraid release `6ca5a19` serves the immutable completion trail and
quiet states. The release tree passed 430 browser checks, 38 storage checks,
and 31 worker checks on disposable Unraid. The browser checks exercised
keyboard focus, reduced motion, truthful empty and archive states, and
overflow at 320px, 393px, 768px, 1024px, and 1440px. The completion-trail
fixtures exercised accepted artifact links, removed-source labels, and
immutable snapshots across reopen and recompletion.

The live revision and all seven services were healthy. Read-only browser
smoke passed on private HTTP and HTTPS at 393px and 1440px. Live projects had
no completed milestone available for trail inspection, so rendering
evidence comes from disposable fixtures. Both backup restore drills and
the previous-image rehearsal with retained completion history passed.

The completion-trail acceptance finished with private release `e47f909`,
integrated in Momentum PR #112 and pinned in server_manager PR #52. The exact
release tree passed 43 storage tests, 31 worker tests, 420 primary browser
tests, and 23 worker-backed browser tests. PostgreSQL fixtures exercised
concurrent milestone completion and run acceptance, stale conflict and retry,
and an oversized UTF-8 snapshot that left the milestone unchanged. Portable
recovery retained the exact snapshot with missing historical records, showed
the unavailable links on read, and rejected conflicting records that were
present.

All seven live services were healthy on 0023. The prior image rehearsal and
the backup restore drills before and after release passed. Private read-only
HTTP and HTTPS browser checks passed at 393px and 1440px. The live workspace
had no completed milestone available for inspection, so the completion-trail
rendering evidence is from disposable fixtures.

## Dependencies

M19-01 is the first reviewable task. M12 supplies continuity facts, M13 supplies dependency-aware quest history, M15 and M16 set interaction and friction constraints, and M17 can later use the same signals for assistant proposals.
