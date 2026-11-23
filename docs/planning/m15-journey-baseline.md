# M15 journey baseline

The baseline ran against the M11 production build `64e80a9` with a disposable PostgreSQL 17.12 database, Chromium 159, and the deterministic simulation worker. The desktop viewport was 1366 × 900 and the touch viewport was 393 × 844. All records and links in the evidence are synthetic.

## Journey matrix

| Journey | Start and action sequence | End state and recovery | Screenshots |
| --- | --- | --- | --- |
| Capture | Open Capture directly → enter a draft → Save → reconnect and retry. | The capture has a distinct queued state and appears in Library after the server confirms it. The header says Hideout on this screen. M10 also checks a real offline reload and preserves a conflicted draft for explicit retry. | [Phone](m15-evidence/capture-queued-phone.png) · [Desktop](m15-evidence/capture-queued-desktop.png) |
| Resume | Paused project detail → Resume project → follow the next actionable quest link. | The saved checkpoint stays visible and the eligible quest opens. When Resume succeeds, focus falls to the page body and the event appears without a live status. M11 covers reading the pinned project and quest offline. | [Phone](m15-evidence/resume-paused-phone.png) · [Desktop](m15-evidence/resume-paused-desktop.png) |
| Quest blocker | Quest board → select the synthetic project → switch to List → open the blocked quest. | The board and detail both show the manual blocker in text. Workspace tests exercise quest edits and preservation of a draft after a conflict. Recheck with prerequisites once M13-01 ships. | [Phone](m15-evidence/quest-blocker-phone.png) · [Desktop](m15-evidence/quest-blocker-desktop.png) |
| Library provenance | Saved link detail → read original URL and inspect preview state → open the linked quest. | The quest retains its canonical link to the same source. The source opens directly, and the linked-work control works with keyboard and touch. | [Phone](m15-evidence/library-provenance-phone.png) · [Desktop](m15-evidence/library-provenance-desktop.png) |
| Run review | Completed simulated run → inspect selected Library context and durable artifact → Accept result. | The review has literal decision controls and preserves the artifact. The chrome identifies it as a Quest and the only explicit return is to that quest. After keyboard Accept, focus falls to the page body. The stale-decision check preserves the artifact and refreshes the current status. | [Phone](m15-evidence/run-review-phone.png) · [Desktop](m15-evidence/run-review-desktop.png) |

## Changes to verify

1. M15-02 gives run detail an explicit return to Runs and names the current screen accurately for both quest and Library attempts. Browser Back should retain the Runs lane and filters. Capture and Offline work should identify their own screens in the header.
2. M15-03 keeps focus in context after Accept and exposes Resume success and queued or saved Capture feedback through live status regions. The Capture recovery checks remain the proof for durable replay and conflicts.
3. M15-04 repeats the journeys on the merged M12 overview and after M13-01 lands. Check narrow reflow, reduced motion, and the announcements in TalkBack and NVDA before closeout.

## Reproduce

Start a production build and the simulation worker with the same disposable PostgreSQL 17 database. Set `DATABASE_URL` and `TEST_DATABASE_URL` to that database, `BASE_URL` to the loopback app, `MOMENTUM_JOURNEY_SCREENSHOTS=1`, and `MOMENTUM_WORKER_TEST=1`. Run `npm test -- tests/m15-journey-evidence.spec.ts --workers=1`. The test attaches screenshots and per-viewport journey details. The capture screenshot pass simulates a dropped save request. The M10 outbox and M11 offline tests cover true browser disconnection separately.

Run the existing M10 capture recovery, M11 offline work, workspace, Library link, Runs and run-conflict suites for related recovery scenarios. Axe scans measure current DOM semantics and contrast. Actual screen-reader announcements require the device walkthrough.

All ten desktop and phone journey checks passed. The script recorded four action groups each for capture and resume, and two each for the blocker, Library, and review paths. Axe reported zero violations on the scanned states. The separate keyboard check confirmed the focus loss on Resume and Accept.

## Verification after the fixes

| Journey | Verified behavior after the fixes |
| --- | --- |
| Capture | Capture and shared drafts identify the Capture screen. One live status element stays mounted through queuing, failed acknowledgement, and saved confirmation. The offline reader has its own page heading and continues to show pinned copies. |
| Resume | The M12 overview names the missing next action when no quest is eligible. Successful Resume focuses the heading and announces that the project is active. The checkpoint and next quest remain available. |
| Quest blocker | The manual blocker remains readable on the board and detail, including at narrow widths. The workspace conflict check preserves the local draft. M13-01 supplies the prerequisite and unblocking cases for closeout. |
| Library provenance | The original URL and preview state remain visible and the canonical link still returns to the same quest. |
| Run review | Run detail identifies Runs and offers All runs alongside the existing target link. Browser Back preserves the filtered list. Request changes creates another attempt and keeps the prior artifact. Keyboard acceptance and stale review recovery keep focus on the current run status. |

Run the journey suite with `MOMENTUM_M15_STRICT=1` and `MOMENTUM_WORKER_TEST=1` for the reduced-motion, reflow, sticky-navigation clearance, and serious or critical axe checks at 320, 393, 768, 1024, and 1440 CSS pixels. Use the same production build, disposable database, and mock worker procedure described above.

All ten strict desktop and phone cases passed on the updated production build. The offline refresh concurrency check passed eight consecutive phone runs after the test kept the project and offline reader open in separate tabs for the refresh and removal.

M15 closeout still requires the M13-01 prerequisite journey, a TalkBack and NVDA walkthrough, and release verification on the private HTTPS rehearsal and Unraid deployment.
