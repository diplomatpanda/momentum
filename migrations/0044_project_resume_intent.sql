-- Preserve the owner's intended quest when pausing a project.
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS resume_quest_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'projects_resume_quest_fk'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_resume_quest_fk
      FOREIGN KEY (resume_quest_id) REFERENCES quests(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS projects_resume_quest_idx
  ON projects (owner_key, resume_quest_id)
  WHERE resume_quest_id IS NOT NULL;
