# M22 — Keep a short list of important work for the week

The owner can open Momentum and answer “What matters this week?” even when many tasks are available. During M8, one dashboard source contained 126 open checkbox rows. A path, completion, dependency and start-date filter explains eligibility. It cannot identify which of those tasks the owner considers important this week. [M8 workflow evidence](../vault-audit/workflow-map.md)

## Work packages

1. **M22-01 · First PR — one weekly list.** Represent a local-calendar week and ordered membership referencing the original quests. Start with a synthetic two-quest week. Include, remove or reorder a quest without changing its project, task status or run history. Save with a version check and reopen from a second browser. Show the source and project for each entry.
2. **M22-02 · Choose the week.** Suggest up to three eligible quests from active work and show the concrete reason each is available. Let the owner choose and reorder the week's list, with access to other open work. Persist that selection and order when suggestions change. Use the owner's choice as the source of weekly importance. [Owner decision and acceptance case](../vault-audit/scenarios.md)
3. **M22-03 · Follow through.** Keep the list accessible from Hideout without adding a fifth camp button. Distinguish remaining, newly blocked and completed work. Accepting a reviewed result follows the existing quest lifecycle. At week change, offer explicit carry-forward and preserve the prior week's record.

## Dependencies and exit

Start the list on shipped quest IDs. Reuse [M13](m13-quest-planning.md) priority and dependency fields as they become available. [M17](m17-movement.md) may summarize a confirmed week later. M26 can preserve historical dashboards and source tasks independently. This milestone gates the native weekly-planning cutover.

Use the [M8 pilot](../vault-audit/pilot.json). Two quests are eligible. Only the selected important quest appears on the week. Completing it removes it from remaining work and preserves a link to its source in week history. A later candidate never silently replaces it. Check week rollover, a stale reorder from a second browser, phone layout, and keyboard access.

### M22-02 candidate contract

Candidate suggestions are a read-only projection in the existing weekly-list
response. The server selects at most three local-owner quests with status
`ready`, `in_progress`, or `review`, no manual blocker, no blocked active run,
an active project (`idea`, `exploring`, or `active`) when project-linked, an
active source when source-linked, and no incomplete prerequisite. Done quests,
archived or paused/done projects, archived Library sources, selected week
members, and incomplete-prerequisite work are excluded. Ranking uses only
shipped facts: status lane (`in_progress`, then `review`, then `ready`),
`updated_at DESC`, and quest ID. No future priority or target-window field is
introduced.

Each suggestion carries its canonical quest, project, and source projection
plus a concrete persisted reason (`Already in progress.`, `Needs review.`,
`Prerequisites are complete.`, or `Ready to start.`). Refresh replaces only
the suggestion projection; a dirty local ordered draft remains intact. Adding
a suggestion changes the draft and requires the existing explicit Save list
action. M22-02 adds no migration, mutation, rollover, carry-forward, or second
feed/API.

### M22-03 follow-through contract

The current-week response also includes the immediately prior civil Monday's
membership as read-only history. Each quest projection derives
`followThrough` from canonical current facts: `done` is `completed`; a manual
blocker, latest local blocked run, incomplete prerequisite, or terminal project
state is `newly_blocked`; all other selected work is `remaining`. No membership
change, quest mutation, run mutation, or silent replacement occurs when a week
changes.

The owner may explicitly append the prior week's ordered IDs to the current
local draft with “Carry forward last week”; the existing optimistic Save action
is still required. Prior membership, order, version, project, source, status,
and run history remain intact. Week arithmetic is civil-date based, including
the year boundary. Hideout links quietly to `/quests#weekly-shortlist` while
the four camp buttons remain unchanged.

### Release evidence

M22 shipped on private Unraid in Momentum `bb0ade1`. The release includes
`0017_weekly_shortlist`, the owner’s ordered selection, up to three explained
candidates, and explicit carry-forward. The focused test run passed 16 browser
checks for desktop and phone, including stale edits and week rollover. The
integrated release passed both verification gates. Read-only live checks
confirmed the current and previous week response, and the weekly panel opened
at 393 and 1440 pixels. The operations pin was merged through
`server_manager` PR #44 at `d4594dc` after health and restore verification.

Acceptance of any historical weekly-planning batch remains part of M26's
source-preservation and reconciliation record.

## Current weekly controls

Use the **+** beside **This week** on Hideout to create a task and append it
to the current week in one transaction. Use the calendar on a Tasks row to
add or remove an existing task. Expanded weekly cards offer individual
removal. Unfinished work rolls forward automatically, and weekly membership
has no count limit.
