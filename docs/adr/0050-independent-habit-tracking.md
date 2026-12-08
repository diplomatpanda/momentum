# 0050. Keep Habit Tracking Independent

## Context

Momentum tasks describe work with a completion lifecycle and optional weekly membership. Library records preserve captured material. A small daily habit tracker needs recurring weekday schedules and date-based check-ins without introducing tasks, streak pressure, or extra content into either domain.

## Decision

Store routines in `habits` and their dated state in `habit_check_ins`. A habit owns a selected set of weekdays, has reversible active/archive state, and retains all check-in rows when archived. Check-in dates are civil dates in the existing America/New_York workspace calendar. Only dates in the current Sunday–Saturday week through today can be changed. Unchecking changes the row to `completed=false` rather than deleting history.

Show the tracker as an initially open, locally remembered disclosure above This Week on Hideout. Habit creation and editing require a connection. Check-ins use the existing offline mutation outbox and resolve through standard sync conflicts. The current week is the only browsable interval in this release; older history remains in storage and portable recovery.

Portable selected recovery adds an explicit `habitIds` root. Habit bundles use workspace profile version 4 and include each selected habit's full check-in history. Bundles without habit selections keep the existing profile contract and remain compatible. Habit recovery requires migration `0079_habits`.

Do not add streaks, rewards, reminders, quantitative targets, or side effects on tasks and This Week.

## Consequences

- Check-ins are a separate persistent and offline-synchronized domain.
- Undo and archive are reversible, and backup/restore retains history.
- The UI remains small and lives on the homepage; browsing older dates and aggregate statistics are outside this release.
