ALTER TABLE content_items
  ADD COLUMN IF NOT EXISTS original_body TEXT,
  ADD COLUMN IF NOT EXISTS original_user_comment TEXT;
