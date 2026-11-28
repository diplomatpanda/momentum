-- Project areas and nested projects.
CREATE TABLE IF NOT EXISTS project_areas (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS project_areas_owner_name_idx
  ON project_areas (owner_key, lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS project_areas_owner_id_idx
  ON project_areas (owner_key, id);

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS parent_project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS area_id UUID REFERENCES project_areas(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS projects_parent_updated_idx
  ON projects (parent_project_id, updated_at DESC, id);
CREATE INDEX IF NOT EXISTS projects_area_updated_idx
  ON projects (area_id, updated_at DESC, id);

-- Keep hierarchy integrity in the database as well as in the application. The
-- recursive walk is owner-scoped and uses UNION to terminate safely if legacy
-- data already contains a malformed loop.
CREATE OR REPLACE FUNCTION momentum_projects_no_cycle()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- Serialize hierarchy writes so two concurrent moves cannot each pass the
  -- recursive check against the same snapshot and commit a cycle together.
  PERFORM pg_advisory_xact_lock(hashtextextended('momentum:project-hierarchy:' || NEW.owner_key, 0));
  IF NEW.parent_project_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.parent_project_id = NEW.id THEN
    RAISE EXCEPTION 'A project cannot be its own parent.' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM projects p
    WHERE p.id = NEW.parent_project_id AND p.owner_key = NEW.owner_key
  ) THEN
    RAISE EXCEPTION 'Parent project belongs to another workspace.' USING ERRCODE = '23503';
  END IF;
  IF EXISTS (
    WITH RECURSIVE ancestors(id) AS (
      SELECT NEW.parent_project_id
      UNION
      SELECT p.parent_project_id
      FROM projects p
      JOIN ancestors a ON a.id = p.id
      WHERE p.owner_key = NEW.owner_key AND p.parent_project_id IS NOT NULL
    )
    SELECT 1 FROM ancestors WHERE id = NEW.id
  ) THEN
    RAISE EXCEPTION 'This parent project would create a cycle.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS projects_no_cycle ON projects;
CREATE TRIGGER projects_no_cycle
  BEFORE INSERT OR UPDATE OF parent_project_id ON projects
  FOR EACH ROW EXECUTE FUNCTION momentum_projects_no_cycle();
