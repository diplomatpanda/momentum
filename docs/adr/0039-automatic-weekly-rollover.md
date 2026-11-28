# 0039. Preserve Weekly history through automatic rollover

## Context

Hideout, the Weekly editor, and individual work controls share one Weekly list. Different devices can disagree on the civil date, and rollover can race with user edits.

## Decision

Resolve the active week on the server using Monday midnight in America/New_York. The existing worker processes due weeks in order. Current-week writes first reconcile rollover in the same transaction. The receipt and incoming membership rows commit together, and retries use the receipt to avoid recreating deleted selections. Explicit-date reads remain usable for history.

Keep existing selections ahead of carried work. Retain every eligible entry even if rollover exceeds the manual planning limit. Allow edits to the carried list, and require confirmation before a draft from an earlier week can replace the current list.

Carry a Review using its original enrollment, due date, and canonical state. Earlier outcomes remain attached to their week. New decisions apply to the current occurrence. Removing a Weekly entry edits only the membership.

Full database backups include the owner-wide receipts. A selected-project export does not transfer the workspace rollover cursor.
