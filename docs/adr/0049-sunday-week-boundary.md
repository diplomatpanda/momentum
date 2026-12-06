# 0049. Start This Week on Sunday

## Context

The weekly list, current-week task creation, offline planning projection, and automatic carry-forward share a civil week key. Existing releases use Monday keys in `America/New_York`; changing only the date helper would orphan saved memberships, rollover receipts, and review outcomes.

## Decision

Use Sunday through Saturday for This Week. The current week changes at Sunday 00:00 in `America/New_York`. Continue to carry actionable unfinished items already selected in the prior weekly list, preserving existing entries before carried entries and preserving their order. Do not add unselected workspace tasks.

Migration `0078` rebases every persisted Monday week key to its preceding Sunday, including weekly memberships, rollover receipts, and note-review outcomes. Keep versions and canonical task/review records unchanged. Pre-Sunday offline week IDs resolve to their Sunday key and use the existing optimistic conflict behavior.

This decision supersedes ADR 0039 only for the week boundary. Its locking, idempotency, eligibility, order, and receipt behavior remain in force. Recurring-task schedules continue using their separate Monday-based calendar rule.
