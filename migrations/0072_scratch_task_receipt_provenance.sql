-- Receipts from the original conversion code do not record whether it
-- created the target or reused it. Undo restores their source only.
ALTER TABLE scratch_conversions
  ADD COLUMN task_created BOOLEAN NOT NULL DEFAULT FALSE,
  ADD CONSTRAINT scratch_conversions_created_task_check
    CHECK (NOT task_created OR (target_kind = 'task' AND target_id IS NOT NULL));
