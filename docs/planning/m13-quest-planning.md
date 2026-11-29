# M13 — Quest planning, routines, and portfolio

## Outcome

The owner can turn a goal into manageable quests, understand what is blocked, reuse a proven sequence when useful, and see competing work across projects. Manual work remains first-class and agent-reviewed quests retain their review lifecycle.

## Current baseline

Quests support persistent details, project links, status transitions, board and list views, and run assignment. Projects own milestones and archive/restore. Archiving a project hides its quests. See [workspace quests](../../components/workspace-quests.tsx), [quest routes](../../app/quests), and [workspace data access](../../lib/db/workspace.ts).

## Work packages

1. **M13-01, breakdown and dependencies.** Add optional parent quest and milestone links within a project and directed prerequisite links. Preserve the existing manual blocker reason. The first PR adds prerequisite links with cycle rejection, idempotent writes and board/list fixtures. Follow with parent and milestone grouping and integrate prerequisites into the existing next-action selection. Completing a prerequisite makes an otherwise eligible quest actionable. Its own status and any active run remain under the existing lifecycle.
2. **M13-02, templates and optional recurrence.** Add user-owned project and quest templates with a preview before creation. The basic template slice stores owner-scoped versioned templates, applies an explicitly reviewed snapshot in one transaction with a durable replay receipt, and preserves source-template provenance and canonical events. Recurrence creates a new instance with a source-template link. Skipping or rescheduling records an event and leaves prior instances intact. An active run must be cancelled or reviewed before its instance is rescheduled. Depend on M13-01 only where dependencies appear in the template.
3. **M13-03, portfolio planning.** Add priority and optional target window to projects and quests, then provide a cross-project planning view with safe batch status and priority edits. Every batch reports partial conflicts and preserves per-record history. Depend on M13-01 and M12-01. See the [shared contract proposal](m13-03-portfolio-contract.md) before implementation.
4. **M13-04, review and accessibility.** Test breakdown, dependency blocking, template creation, recurrence skip, active-run protection, and portfolio batch conflict at mobile and desktop widths. Depend on all prior slices.

## Interfaces and acceptance

Dependency and recurrence APIs must expose stable IDs, versions, source-template links, and event history. Next-action computation must be deterministic from current state. Acceptance includes cycle rejection, an unblocked child becoming actionable after its prerequisite completes, a skipped recurrence preserving its source, a run-protected reschedule, and a batch edit that reports one stale record without applying it. The exit condition is three independently testable slices with no automatic quest completion from planning actions.

## Dependencies

M13-01 is the first reviewable task. M12 supplies project context and M20 later verifies export of relationships. M15 and M16 cover the planning UX. M17 can propose a breakdown only after M13-01 is stable.

## Prerequisite release evidence

Momentum PRs #55 and #57 delivered same-project prerequisite links, versioned removal, and the readiness check for `0015_quest_prerequisites`. The first prerequisite release ran app commit `16a5da807b240fcfa5d30ed641f07a28f2646801`, pinned through server_manager PR #42.

Before the first deployment of `0019_quest_grouping`, the migration adds
owner-and-project foreign keys for parent and milestone links. Those keys
protect stored groups when an older runtime attempts to move a grouped quest
during rollback. Ungrouped quests retain their existing project-move behavior.

- **Fixture:** Six phone and desktop checks exercised concurrent cycle rejection, replay, readiness ordering, Hideout review attention, and adding or removing links from the quest detail. The exact integrated release passed `npm run verify` and `npm run verify:integration`, with 305 browser checks, 24 worker checks, and three storage checks passing.
- **Live:** The release marker, current revision, and rollback link matched. All seven containers reported healthy, the migration was present, and the post-release backup restored successfully. Private HTTPS health and readiness passed. Chromium opened Hideout and switched the Quests board and list at 393px and 1440px without overflow. The workspace contained no active project-linked quest for a live prerequisite detail check, so the link behavior evidence comes from the disposable fixtures.

## Grouping release evidence

M13-01 is complete. The grouping release runs app commit
`fb294c1b725f6d26b64f52b6903381c3ff74a09f` with `0019_quest_grouping`,
pinned by server_manager PR #45. App PR #66 delivered parent and milestone
grouping and grouped restore. PR #86 added database constraints that protect
both endpoints of those links during rollback.

- **Fixture:** The exact release passed `npm run verify` and
  `npm run verify:integration` with 377 browser checks, 31 worker checks, and
  25 storage checks. Separate grouping checks exercised project scope,
  cycle rejection, replay, keyboard controls, and active runs at phone and
  desktop widths. The old writer could move an unprotected grouped child to
  another project in the disposable rehearsal. With the release constraints,
  that attempt failed and the existing link remained intact.
- **Live:** The release marker, current source, and rollback source matched.
  All seven containers reported healthy. The migration and its three grouping
  constraints were validated, and the asset mount remained read-only. Both
  backup restore drills passed. Chromium opened Hideout and switched the Quests
  board and list at 393px and 1440px. It also opened Movement over private
  HTTPS and the legacy LAN HTTP listener.

## Template release evidence

The preview and apply slice of M13-02 is live on `0a3a759` with
`0023_workspace_templates`. App PR #108 added versioned project and quest
templates, explicit preview and apply, recorded source-template versions, and
retry receipts. server_manager PR #50 pins the exact release.

The verified runtime passed 438 browser, 39 storage, and 31 worker checks
on disposable Unraid. Those checks covered stale previews, exact replay
after a lost response, canonical project and quest navigation, and preview
before creation. The previous live image booted against retained 0023
state in rehearsal, including template receipts and provenance.

All seven services passed live health and both backup restore drills
passed. Read-only smoke confirmed the template listings and dialog at
393px and 1440px, including Escape and focus restoration. Template creation
and application were exercised on disposable data.

At this release, recurrence still required recovery of its template
definitions, versions and receipts. The selected-series profile below
provided that recovery before recurrence writes were enabled.

## Portfolio release evidence

M13-03 is live on app commit `87ad9c8333a449f840f9a15a715819788a6bc7eb`
with migration `0027_portfolio`. Momentum PR #121 added cross-project
planning, priority and target windows, and reviewed batches that report
per-record conflicts. server_manager PR #56 pins the exact release.

- **Fixture:** The exact merged tree passed `npm run verify` and
  `npm run verify:integration` on disposable Unraid. The integration
  run passed 466 browser, 68 storage, and 31 worker checks. A separate
  offline Collections check added two browser passes. Focused Portfolio
  coverage exercised stale edit conflicts, replay after a lost response,
  active-run protection, and retained state. The previous app image
  booted against disposable 0027 data and preserved Portfolio fields,
  receipts, quest history, and the earlier synthetic ledger.
- **Live:** The deployed revision and rollback link matched the reviewed
  commits. All seven services were healthy, the 0027 constraints
  were present, and both backup restore drills passed. Chromium opened
  Portfolio and changed its sort order at 393px and 1440px without
  horizontal overflow. The browser smoke used read-only operations.

## Recurrence and milestone completion

M13 is complete. Momentum PR #136 delivered M13-02 recurrence and
M13-04 review on app commit `653c07fb8b500386f47601e79fe42ddfa0521c22`.
server_manager PR #63 pins the release and verifies migration
`0028_recurrence` alongside the existing `0036_gallery_occurrences`.

On Tasks, open **Planning tools → Recurrence** to preview a schedule from a reviewed project
or quest template. Confirm one date to create an instance, skip it, or
reschedule it. Editing a series changes future previews while recorded
dates, template pins and history stay linked to their original records.
Generated work uses the normal assignment flow.

- **Fixture.** Both application verification commands passed on the exact
  released tree with 511 browser, 126 storage and 31 worker passes.
  Database tests covered stale previews, retries after lost responses,
  concurrent date collisions, rollback of an interrupted transaction and
  rescheduling against run admission. Responsive review covered 320px,
  393px and desktop, including Axe, focus, blocked dates, and the
  prerequisite, grouping, template, board/list and Portfolio journeys.
- **Selected recovery.** Project and project-linked quest series created
  with the app’s recurrence commands round-tripped to clean disposable
  PostgreSQL databases.
  The packaged non-root export and dry run passed. Exact replay verified
  historical template pins, canonical links, occurrence dates and original
  receipts. Project and imported-gallery recovery tests also passed.
- **Rollout.** The previous image served a disposable workspace containing
  materialized recurrence records and both migrations. Live Unraid passed
  all seven service health checks, pre- and post-release backup restore
  drills, package checksum checks, and private read-only browser smoke at
  393px and 1440px.

The [recurrence recovery contract](m13-02-recurrence-recovery-schema-gate.md)
defines the selected-series bundle. Wider M20 record families and accepted
M26 vault pilot recovery remain separate.
