-- Rebase Monday week keys to the preceding Sunday without changing the
-- selected work, ordering, versions, or rollover history.
ALTER TABLE weekly_quest_memberships
  DROP CONSTRAINT IF EXISTS weekly_quest_memberships_owner_key_week_start_fkey;

ALTER TABLE weekly_weeks
  DROP CONSTRAINT IF EXISTS weekly_weeks_check,
  DROP CONSTRAINT IF EXISTS weekly_weeks_week_start_check;

ALTER TABLE weekly_rollover_receipts
  DROP CONSTRAINT IF EXISTS weekly_rollover_receipts_week_start_check,
  DROP CONSTRAINT IF EXISTS weekly_rollover_receipts_previous_week_start_check;

UPDATE weekly_quest_memberships SET week_start = week_start - 1;
UPDATE weekly_weeks SET week_start = week_start - 1;
UPDATE note_review_outcomes SET week_start = week_start - 1;
UPDATE weekly_rollover_receipts
SET week_start = week_start - 1,
    previous_week_start = previous_week_start - 1;

ALTER TABLE weekly_weeks
  ADD CONSTRAINT weekly_weeks_sunday_start_ck
    CHECK (EXTRACT(ISODOW FROM week_start) = 7);

ALTER TABLE weekly_rollover_receipts
  ADD CONSTRAINT weekly_rollover_receipts_sunday_week_start_ck
    CHECK (EXTRACT(ISODOW FROM week_start) = 7),
  ADD CONSTRAINT weekly_rollover_receipts_sunday_previous_week_start_ck
    CHECK (EXTRACT(ISODOW FROM previous_week_start) = 7);

ALTER TABLE weekly_quest_memberships
  ADD CONSTRAINT weekly_quest_memberships_owner_key_week_start_fkey
    FOREIGN KEY (owner_key, week_start)
    REFERENCES weekly_weeks(owner_key, week_start) ON DELETE CASCADE;
