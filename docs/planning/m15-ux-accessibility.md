# M15 — UX and accessibility

## Outcome

The five most frequent work journeys feel clear on a phone and remain efficient on desktop. The visual direction stays dark, calm, character-led, and organized around the four standard camp buttons.

## Review journeys

1. Capture a note or URL, queue it offline, and confirm the saved or queued state.
2. Resume a paused project and identify its next actionable quest.
3. Break down or update a quest and understand dependencies or blockers.
4. Find a Library source, inspect its provenance, and return to its linked work.
5. Review a run, inspect its artifact and sources, and request changes or accept it.

## Work packages

See the [M15-01 journey baseline](m15-journey-baseline.md) for the shipped flows and reproducible findings.

For the baseline, capture the starting screen, action and destination of each journey. The proposed phone flow keeps a capture acknowledgement next to the draft, opens the next eligible quest from Resume, opens a blocker from the board, returns from a Library source to the same quest, and keeps the artifact, its sources and review actions reachable in one run detail. If the current screen already meets a target, retain it and add coverage. Use the shipped manual blocker for the first pass and add dependency cases once M13-01 lands.

1. **M15-01, evidence pass.** Record current taps, focus order, labels, responsive layout, loading, empty, offline, conflict, and failure states for each journey. The first PR is a sanitized journey matrix with synthetic-fixture screenshots and accessibility findings. Check that titles, URLs, checkpoints, browser chrome and notifications reveal no private data before attaching evidence.
2. **M15-02, navigation and orientation.** Improve headings, breadcrumbs or back actions, contextual status text, and return paths across Hideout, Quests, Library, and Runs. Preserve direct URLs and browser history. Depend on M15-01.
3. **M15-03, forms and review controls.** Consolidate repeated labels, error placement, dialog focus, touch target sizing, and approval language. Depend on M15-01.
4. **M15-04, responsive and reduced-motion pass.** Verify 320, 393, 768, 1024, and 1440px layouts, keyboard operation, screen-reader status announcements, visible focus, and reduced motion. Depend on M15-02 and M15-03.

## Interfaces and acceptance

Reuse semantic buttons, dialogs, `aria-live` status regions, and existing versioned APIs. Do not hide literal actions behind RPG vocabulary. Acceptance covers direct navigation and browser back, dialog Escape and focus return, a queued capture, a stale edit, a blocked run, and no horizontal overflow. The exit condition is an axe review with no new serious issue and a documented before and after for each journey.

## Dependencies

M15-01 is the first reviewable task. M12 and M13 provide the project and quest states under review. M11 supplies offline states. M16 uses the evidence pass to prioritize friction work. M19 consumes the approved interaction patterns.
