# M25 follow-up schema rehearsal

Migration \`0039_people_followups_privacy\` adds a follow-up projection,
per-version historical state and append-only action receipts. See the
[architecture decision](../adr/m25-follow-ups-guide-and-recovery.md) for
the established writer and recovery contracts.

The migration derives historical statuses from each version's recorded
\`follow_up_on\`. The action table binds owner, person, interaction, consecutive
snapshot versions, dates, and the result checksum. The live DAL appends the
next snapshot, records the receipt, and advances the projection atomically.
Receipt timestamps and the original workspace calendar date support exact
replay and review.

Before release, apply the migration to a disposable copy of the previous
schema, check old and new interaction snapshots, and open the upgraded
database through the previous image. Verify metadata edits, reject legacy
dated writes, and then verify forward replay. Keep the additive schema and
retained rows when rolling back the image.
