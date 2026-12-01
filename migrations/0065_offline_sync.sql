-- Read-only offline workspace feed.  This is deliberately an append-only
-- notification log: projection bodies are produced by the server allowlist,
-- never by serialising arbitrary rows in a trigger.
CREATE TABLE IF NOT EXISTS offline_sync_state (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  epoch UUID NOT NULL DEFAULT gen_random_uuid(),
  next_sequence BIGINT NOT NULL DEFAULT 1,
  retention_started_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO offline_sync_state (id) VALUES (TRUE)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS offline_sync_changes (
  sequence BIGINT PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  operation TEXT NOT NULL CHECK (operation IN ('upsert', 'delete')),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS offline_sync_changes_owner_sequence_idx
  ON offline_sync_changes (owner_key, sequence);
CREATE INDEX IF NOT EXISTS offline_sync_changes_owner_entity_idx
  ON offline_sync_changes (owner_key, kind, entity_id, sequence DESC);

-- Bootstrap sessions make a repeatable-read snapshot resumable without
-- exposing rows committed after its snapshot sequence.
CREATE TABLE IF NOT EXISTS offline_sync_bootstraps (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  epoch UUID NOT NULL,
  snapshot_sequence BIGINT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS offline_sync_bootstrap_records (
  bootstrap_id UUID NOT NULL REFERENCES offline_sync_bootstraps(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  data JSONB,
  PRIMARY KEY (bootstrap_id, ordinal)
);

CREATE INDEX IF NOT EXISTS offline_sync_bootstrap_records_page_idx
  ON offline_sync_bootstrap_records (bootstrap_id, ordinal);

CREATE OR REPLACE FUNCTION momentum_offline_sync_capture()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  row_data JSONB;
  old_data JSONB;
  row_id TEXT;
  old_id TEXT;
  row_version INTEGER;
  owner TEXT;
BEGIN
  -- A portable restore inserts authoritative workspace rows.  Those writes
  -- must not become device changes with a cursor from before the restore.
  IF current_setting('momentum.offline_sync_restore', true) = '1' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  row_data := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  old_data := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE NULL END;
  owner := COALESCE(row_data->>'owner_key', 'local');
  IF TG_ARGV[1] = '__weekly_membership' THEN
    row_id := concat_ws(':', row_data->>'week_start', row_data->>'position',
      COALESCE(row_data->>'quest_id', ''), COALESCE(row_data->>'quest_group_id', ''));
  ELSIF TG_ARGV[1] = '__prompt' THEN
    row_id := (row_data->>'prompt_key') || CASE WHEN row_data->>'companion_id' IS NULL THEN '' ELSE ':' || (row_data->>'companion_id') END;
  ELSE
    row_id := row_data->>TG_ARGV[1];
  END IF;
  IF TG_OP = 'UPDATE' AND TG_ARGV[1] = '__weekly_membership' THEN
    old_id := concat_ws(':', old_data->>'week_start', old_data->>'position',
      COALESCE(old_data->>'quest_id', ''), COALESCE(old_data->>'quest_group_id', ''));
    IF old_id IS DISTINCT FROM row_id THEN
      PERFORM pg_advisory_xact_lock(hashtext('momentum:offline-sync:' || owner));
      INSERT INTO offline_sync_changes(sequence, owner_key, kind, entity_id, version, operation)
      SELECT next_sequence, owner, TG_ARGV[0], old_id, 1, 'delete'
      FROM offline_sync_state WHERE id=TRUE;
      UPDATE offline_sync_state SET next_sequence=next_sequence + 1 WHERE id=TRUE;
    END IF;
  END IF;
  row_version := COALESCE(NULLIF(row_data->>COALESCE(TG_ARGV[2], 'version'), '')::INTEGER, 1);
  IF row_id IS NULL OR row_id = '' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('momentum:offline-sync:' || owner));
  INSERT INTO offline_sync_changes(sequence, owner_key, kind, entity_id, version, operation)
  SELECT next_sequence, owner, TG_ARGV[0], row_id, row_version,
    CASE WHEN TG_OP = 'DELETE' THEN 'delete' ELSE 'upsert' END
  FROM offline_sync_state WHERE id=TRUE;
  UPDATE offline_sync_state SET next_sequence=next_sequence + 1 WHERE id=TRUE;
  -- Aggregate projections are emitted with the child change so replay can
  -- compare the same versioned object that the offline command mutates.
  IF TG_ARGV[0] = 'weekly_membership' THEN
    INSERT INTO offline_sync_changes(sequence, owner_key, kind, entity_id, version, operation)
    SELECT next_sequence, owner, 'weekly_week', row_data->>'week_start', version, 'upsert'
    FROM offline_sync_state, weekly_weeks
    WHERE offline_sync_state.id=TRUE AND weekly_weeks.owner_key=owner
      AND weekly_weeks.week_start=(row_data->>'week_start')::date;
    UPDATE offline_sync_state SET next_sequence=next_sequence + 1
    WHERE id=TRUE AND EXISTS (
      SELECT 1 FROM weekly_weeks WHERE owner_key=owner AND week_start=(row_data->>'week_start')::date
    );
  ELSIF TG_ARGV[0] = 'review_collection_member' THEN
    INSERT INTO offline_sync_changes(sequence, owner_key, kind, entity_id, version, operation)
    SELECT next_sequence, owner, 'review_collection', row_data->>'collection_id', version, 'upsert'
    FROM offline_sync_state, review_collections
    WHERE offline_sync_state.id=TRUE AND review_collections.owner_key=owner
      AND review_collections.id=(row_data->>'collection_id')::uuid;
    UPDATE offline_sync_state SET next_sequence=next_sequence + 1
    WHERE id=TRUE AND EXISTS (
      SELECT 1 FROM review_collections WHERE owner_key=owner AND id=(row_data->>'collection_id')::uuid
    );
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$;

DO $$
DECLARE
  spec TEXT[] := ARRAY[
    'content_items|library|id|version',
    'project_areas|project_area|id|version',
    'projects|project|id|version',
    'quest_groups|quest_group|id|version',
    'quests|quest|id|version',
    'project_milestones|milestone|id|version',
    'weekly_weeks|weekly_week|week_start|version',
    'weekly_quest_memberships|weekly_membership|__weekly_membership|',
    'agent_prompts|prompt|__prompt|version',
    'agents|crew|id|version',
    'agent_runs|run|id|version',
    'run_events|run_event|id|',
    'run_artifacts|run_artifact|id|',
    'content_item_attachments|attachment_manifest|id|version',
    'review_collections|review_collection|id|version',
    'review_collection_members|review_collection_member|id|version',
    'note_relations|note_relation|id|version',
    'people|person|id|version',
    'person_interactions|person_interaction|id|version',
    'person_follow_up_actions|follow_up|id|',
    'project_templates|project_template|id|version',
    'quest_templates|quest_template|id|version',
    'recurrences|recurrence|id|version',
    'recurrence_occurrences|recurrence_occurrence|id|version',
    'agent_prompt_history|prompt_history|id|',
    'product_workflows|product_workflow|id|version',
    'product_activity_events|activity_event|id|',
    'person_relationships|person_relationship|id|version',
    'movement_review_sources|movement_review_source|id|',
    'movement_review_items|movement_review_item|id|version',
    'movement_review_conversions|movement_review_conversion|id|'
  ];
  item TEXT;
  parts TEXT[];
  trigger_name TEXT;
BEGIN
  FOREACH item IN ARRAY spec LOOP
    parts := string_to_array(item, '|');
    trigger_name := 'offline_sync_' || parts[2] || '_capture';
    IF to_regclass(parts[1]) IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM pg_trigger WHERE tgname = trigger_name
    ) THEN
      EXECUTE format(
        'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I
         FOR EACH ROW EXECUTE FUNCTION momentum_offline_sync_capture(%L,%L,%L)',
        trigger_name, parts[1], parts[2], parts[3], NULLIF(parts[4], '')
      );
    END IF;
  END LOOP;
END;
$$;

