# M16 — Reduce everyday friction

## Outcome

Frequent work takes fewer repeated choices and context switches while preserving source fidelity, Undo, explicit scope, and human approval for consequential actions.

## Measurement baseline

Use the M15 journey matrix and tally each completed synthetic journey locally from its fixed starting screen. Measure time to first usable capture, taps or key actions to resume work, fields entered to create a quest, navigation changes before run review, and recoveries after an offline or conflict state. Do not record note bodies, URLs, credentials, or provider prompts.

### M16-01 fixture and evidence

`tests/m16-friction-baseline.spec.ts` repeats the five M15 journeys three times
at the Playwright phone (393 × 844) and desktop (1366 × 900) viewports. Setup
records are created through the API with synthetic values; user counts begin
only after the fixed start screen is ready. The driver records aggregate
medians and maxima only: taps, keyboard activations, distinct text fields,
distinct route changes, offline/conflict recoveries, and observed wall-clock
time. It also records three labeled target segments: saved capture →
source-linked quest draft, Hideout → last active quest, and visible pending
review → artifact and decision controls. No note body, URL, credential,
provider prompt, record ID, or per-step trace is emitted.

The run below used source `0f24fee`, a disposable PostgreSQL 17 database, the
deterministic mock worker, Chromium 159, and the isolated lab runner. Ranking
is transparent and is based on the primary segment's median taps + keyboard
activations + route changes, with ties kept in M15 matrix order (Capture,
Resume, Quest blocker, Library provenance, Run review); timing is an observed
baseline, not a performance promise. The saved-capture follow-on is shown separately because it is the
candidate M16-02 path.

| Rank | Journey | Primary desktop (taps / keys / routes / fields) | Primary phone (taps / keys / routes / fields) | Recovery | Follow-on segment |
| ---: | --- | --- | --- | --- | --- |
| 1 | Run review | 3 / 1 / 1 / 1 | 3 / 1 / 1 / 1 | 0 offline, 0 conflict | visible controls: 1 tap, 1 route |
| 2 (tie) | Resume | 2 / 0 / 1 / 0 | 2 / 0 / 1 / 0 | 0 offline, 1 conflict | Hideout → quest: 1 tap, 1 route; stale checkpoint recovery |
| 2 (tie) | Quest blocker | 2 / 0 / 1 / 0 | 2 / 0 / 1 / 0 | 0 offline, 0 conflict | — |
| 4 (tie) | Capture | 2 / 0 / 0 / 1 | 2 / 0 / 0 / 1 | 1 offline, 0 conflict | saved → quest draft: 4 taps, 3 routes, 1 field |
| 4 (tie) | Library provenance | 1 / 0 / 1 / 0 | 1 / 0 / 1 / 0 | 0 offline, 0 conflict | — |

Observed primary median/p95 time in milliseconds was Capture 386/513 desktop
and 249/312 phone; Resume 410/427 and 362/431; Quest blocker 347/350 and
271/295; Library provenance 198/206 and 161/197; Run review 5,057/5,065 and
4,563/4,683. Follow-on medians were saved capture → quest draft 969 desktop /
632 phone, Hideout → quest 175 / 153, visible review controls 228 / 196, and
stale checkpoint recovery 749 / 349. The stale recovery entered two fields,
used three taps, and made zero route changes in both viewports. These are
reproducibility evidence only.

The test's acceptance ceilings are harness guards, not product promises:
Capture ≤15 s p95, 4 taps, 0 keyboard activations, 1 field, 0 routes and
exactly one offline recovery; Resume ≤10 s, 2 taps, 0 keys, 0 fields, 1
route; Quest blocker ≤10 s, 3 taps, 0 keys, 0 fields, 1 route; Library
provenance ≤10 s, 1 tap, 0 keys, 0 fields, 1 route; Run review ≤30 s, 7
taps, 1 keyboard activation, 1 field, 1 route. All journeys require zero
conflict recoveries except the Resume stale-checkpoint fixture, which requires
one explicit recovery. Future M16 behavior work should compare against the
segments above and preserve explicit Undo and approval.

Reproduce with a disposable database and local production server/worker:

```text
MOMENTUM_M16_EVIDENCE=1 MOMENTUM_WORKER_TEST=1 \
MOMENTUM_M16_REPETITIONS=3 BASE_URL=http://127.0.0.1:3206 \
DATABASE_URL=$DISPOSABLE_URL TEST_DATABASE_URL=$DISPOSABLE_URL \
npm test -- tests/m16-friction-baseline.spec.ts --workers=1
```

The test writes only the aggregate attachment
`m16-friction-baseline.json`; temporary observation sheets are not created.

### M16-05 after measurement

The same `m16-friction-baseline.spec.ts` driver has an explicit after mode;
without `MOMENTUM_M16_AFTER=1` it retains the M16-01 journey setup, counts,
thresholds, and baseline output. After mode repeats the same five journeys,
three repetitions, and phone/desktop projects, then adds two real follow-on
segments: the one-click **Make quest** action from the saved-capture
acknowledgement and the project Resume **Open full review** shortcut. The
existing capture disconnect/offline recovery, stale checkpoint conflict,
review revision, and cleanup paths remain in the same run; cancellation and
disconnected-run checks are covered by the targeted workflow fixtures below.

Use independent disposable PostgreSQL databases, production builds, and mock
workers for the two revisions. Run the baseline from `0f24fee` and retain the
aggregate for each Playwright project. Copy those two files into a fresh
evidence directory as `m16-friction-baseline-desktop.json` and
`m16-friction-baseline-phone.json`. The after run reads them from
`MOMENTUM_M16_EVIDENCE_DIR` and writes its comparisons alongside them. Record
the tested revisions and keep only the aggregate files.

Run the following in the baseline checkout, with its local web server and
mock worker running against `BASELINE_DB`. Copy the aggregates before running
another Playwright command in that checkout.

```sh
EVIDENCE_DIR="$(mktemp -d)"
MOMENTUM_M16_EVIDENCE=1 MOMENTUM_WORKER_TEST=1 MOMENTUM_M16_REPETITIONS=3 \
  BASE_URL=http://127.0.0.1:3206 DATABASE_URL="$BASELINE_DB" \
  TEST_DATABASE_URL="$BASELINE_DB" \
  npm test -- tests/m16-friction-baseline.spec.ts --workers=1
for viewport in desktop phone; do
  baseline="$(find output/playwright/test-results -maxdepth 2 -type f \
    -path "*-$viewport/m16-friction-baseline.json")"
  test -f "$baseline" || exit 1
  cp "$baseline" "$EVIDENCE_DIR/m16-friction-baseline-$viewport.json"
done
```

In the after checkout, start its local web server and mock worker against a
separate `DISPOSABLE_URL` and reuse the evidence directory.

```sh
MOMENTUM_M16_AFTER=1 MOMENTUM_M16_EVIDENCE=1 MOMENTUM_WORKER_TEST=1 \
  MOMENTUM_M16_REPETITIONS=3 MOMENTUM_M16_EVIDENCE_DIR="$EVIDENCE_DIR" \
  BASE_URL=http://127.0.0.1:3206 DATABASE_URL="$DISPOSABLE_URL" \
  TEST_DATABASE_URL="$DISPOSABLE_URL" \
  npm test -- tests/m16-friction-baseline.spec.ts --workers=1
```

Run the focused transport/state checks against the same disposable stack:

Enable the seeded Scout and grant `read_library` and `write_draft` in the
disposable database before running the simulation or availability specs.
Those specs expect an enabled companion with those grants. The measured
journey provisions and clears its own temporary grants.

```sh
env MOMENTUM_WORKER_TEST=1 DATABASE_URL="$DISPOSABLE_URL" TEST_DATABASE_URL="$DISPOSABLE_URL" BASE_URL=http://127.0.0.1:3206 npm test -- tests/m16-capture-to-quest.spec.ts tests/simulation-workflow.spec.ts --workers=1
```

The first fixture covers disconnected capture and reversible draft/Undo
behavior. The workflow fixture covers cancellation, retry, stale run versions,
and unavailable/approval transitions.

### M16-05 measured comparison

The disposable Linux runner measured `0f24fee` before and `369d3a7` after with
separate databases and the mock worker. Each of the two viewport runs repeated
all five journeys three times. The values below are medians for both viewports.

| Segment | Before | After |
| --- | --- | --- |
| Saved capture to source-linked quest draft | 4 taps, 3 route changes | 1 tap, 1 route change |
| Hideout to last actionable quest | 1 tap, 1 route change | 1 tap, 1 route change |
| Visible pending review to artifact and decision controls | 1 tap, 1 route change from the original review entry | 1 tap, 1 route change from either the original entry or the project Resume panel |
| Stale checkpoint recovery | 3 taps, 0 route changes | 3 taps, 0 route changes |

Primary journey tap, keyboard, and route counts also matched at both widths
for capture, resume, quest blocker, Library provenance, and run review. The
comparisons are fixture evidence from the same journey definitions. Decisions
still go through the full run review controls.

At `369d3a7`, the supplemental Linux run passed all 20 desktop and phone
checks, including disconnected capture, Undo, stale assignment, cancellation,
review history, and unavailable runner diagnostics.

The M16 runtime shipped in Unraid release `9a03578`. Both standard release
gates passed on that revision. All seven services were healthy after the
deployment, the PostgreSQL restore drill passed, and read-only browser checks
opened Hideout and switched between the Quests board and list at 393px and
1440px. Capture and review decisions were exercised in the disposable
fixtures.

## Work packages

1. **M16-01, friction audit.** Produce a ranked table from five synthetic journeys. Record only aggregate counts per journey and viewport. Delete temporary observation sheets after the counts are checked. The first PR adds measurement fixtures and acceptance thresholds without changing behavior.
2. **M16-02, capture-to-quest.** Offer a direct, reversible path from a saved item to a draft quest with the canonical source attached. Preserve the original capture and show Undo. Depend on M16-01 and existing Library-to-quest behavior.
3. **M16-03, return-to-last-work.** Make the last project, checkpoint, next action, and unresolved review reachable from Hideout or the installed app. Do not silently start a run or alter project state. Depend on M12-01.
4. **M16-04, review shortcut.** Expose pending reviews from relevant project and Hideout contexts while retaining the full Runs page and approval controls. Depend on M15-02 and M16-01.
5. **M16-05, validation.** Re-run the same journeys at mobile and desktop widths, including offline, conflict, cancellation, and disconnected harness states.

### M16-03 implementation note

Hideout now uses one quiet **Local briefing** surface for the selected project
continuity and its briefing facts. The persistent **Continue a project** block
is read-only and uses the canonical M12 project facts: the most recently
updated active or paused project with a saved checkpoint, meaningful activity,
or an actionable quest; its stored decision and next action; and a
project-scoped unresolved review when one exists. The selection rule is shown
in the block, archived projects are excluded, and an empty candidate set leaves
Hideout unchanged. Briefing-only facts and Draft/Refresh/Dismiss controls are
collapsed under **Briefing details** so the resume link, checkpoint, queue
suggestion, and review remain the stable path. The focused disposable journey
is `tests/m16-return-to-work.spec.ts`; it checks the project link, factual
checkpoint text, phone/desktop overflow, and that the existing one-action
next-quest path remains available. For a paused project, the block keeps its
checkpoint and project link and withholds the actionable quest until the owner
resumes the project. If the project's quest or run is already present in **At
camp**, the continuity block omits that repeated description/link so At camp
retains the priority and approval controls.

The continuity entry labels the checkpoint value as **Your saved next action**
and the read-only quest recommendation as **Suggested from the quest queue**.
The recommendation keeps its existing status beside the quest title. Project
Resume uses the same labels, while the checkpoint editor continues to use the
field label **Next action** and the existing checkpoint values and quest ranking
are unchanged.

### M16-04 implementation note

Project Resume now exposes the same owner-scoped unresolved review selection
used by Hideout: the latest actionable approval or completed pending review
for a quest in that project. The shortcut is a direct link to the
full run route and never accepts, discards, retries, or otherwise changes run
state. Archived projects suppress the shortcut, and the project read model
only joins local-owner quests and runs so another workspace cannot leak into
the panel. Hideout, At camp, the full Runs page, and their existing approval
controls remain available. The focused desktop/phone fixture is
`tests/m16-project-review.spec.ts`; future M16 slices can extend the same
review shortcut to additional contexts without adding provider behavior.

## Interfaces and acceptance

Measure from fixed starting screens using the same synthetic workspace. Target one action from a successful capture acknowledgement to a source-linked quest draft, one from Hideout to the last active quest, and one from a visible pending-review item to its artifact and decision controls. Count taps and keyboard activations separately. If an existing path already meets the target, retain it. Record before/after counts and the screens visited. Verify that retry creates one canonical item, Undo reverses only the owner's change, a stale edit keeps its conflict message and a shortcut to review still requires an explicit decision.

## Dependencies

M16-01 precedes all behavior changes. M15 provides the usability evidence. M12 and M13 provide continuity and quest actions. M17 may consume the friction findings when choosing assistant entry points.
