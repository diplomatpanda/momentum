# M16 — Reduce everyday friction

## Outcome

Frequent work takes fewer repeated choices and context switches while preserving source fidelity, Undo, explicit scope, and human approval for consequential actions.

## Measurement baseline

Use the M15 journey matrix and tally each completed synthetic journey locally from its fixed starting screen. Measure time to first usable capture, taps or key actions to resume work, fields entered to create a quest, navigation changes before run review, and recoveries after an offline or conflict state. Do not record note bodies, URLs, credentials, or provider prompts.

## Work packages

1. **M16-01, friction audit.** Produce a ranked table from five synthetic journeys. Record only aggregate counts per journey and viewport. Delete temporary observation sheets after the counts are checked. The first PR adds measurement fixtures and acceptance thresholds without changing behavior.
2. **M16-02, capture-to-quest.** Offer a direct, reversible path from a saved item to a draft quest with the canonical source attached. Preserve the original capture and show Undo. Depend on M16-01 and existing Library-to-quest behavior.
3. **M16-03, return-to-last-work.** Make the last project, checkpoint, next action, and unresolved review reachable from Hideout or the installed app. Do not silently start a run or alter project state. Depend on M12-01.
4. **M16-04, review shortcut.** Expose pending reviews from relevant project and Hideout contexts while retaining the full Runs page and approval controls. Depend on M15-02 and M16-01.
5. **M16-05, validation.** Re-run the same journeys at mobile and desktop widths, including offline, conflict, cancellation, and disconnected harness states.

## Interfaces and acceptance

Measure from fixed starting screens using the same synthetic workspace. Target one action from a successful capture acknowledgement to a source-linked quest draft, one from Hideout to the last active quest, and one from a visible pending-review item to its artifact and decision controls. Count taps and keyboard activations separately. If an existing path already meets the target, retain it. Record before/after counts and the screens visited. Verify that retry creates one canonical item, Undo reverses only the owner's change, a stale edit keeps its conflict message and a shortcut to review still requires an explicit decision.

## Dependencies

M16-01 precedes all behavior changes. M15 provides the usability evidence. M12 and M13 provide continuity and quest actions. M17 may consume the friction findings when choosing assistant entry points.
