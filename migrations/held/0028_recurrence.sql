-- HELD M13-02 recurrence persistence fixture. This file is deliberately
-- outside the default migration runner. A disposable recurrence fixture may
-- apply it, record schema_migrations.id='0028_recurrence' for schema tests,
-- and create the separate runtime marker. Production/default databases must
-- remain unmarked; an old schema_migrations row alone never enables routes.
-- Routes, materialization, scheduling, and provider work remain behind the M20
-- lossless recovery gate.

CREATE OR REPLACE FUNCTION momentum_recurrence_weekdays_valid(value TEXT[])
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  item TEXT;
  seen TEXT[] := '{}';
BEGIN
  IF value IS NULL THEN
    RETURN FALSE;
  END IF;
  FOREACH item IN ARRAY value LOOP
    IF item IS NULL OR item NOT IN ('MO','TU','WE','TH','FR','SA','SU')
       OR item = ANY(seen) THEN
      RETURN FALSE;
    END IF;
    seen := array_append(seen, item);
  END LOOP;
  RETURN TRUE;
END
$$;

CREATE TABLE recurrences (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('project','quest')),
  template_id UUID NOT NULL,
  template_kind TEXT NOT NULL CHECK (template_kind IN ('project','quest')),
  template_version INTEGER NOT NULL CHECK (template_version > 0),
  target_project_id UUID,
  target_project_version INTEGER,
  timezone TEXT NOT NULL CHECK (length(btrim(timezone)) > 0),
  start_date DATE NOT NULL CHECK (start_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  end_date DATE CHECK (end_date IS NULL OR end_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  frequency TEXT NOT NULL CHECK (frequency IN ('daily','weekly','monthly')),
  interval INTEGER NOT NULL CHECK (interval BETWEEN 1 AND 365),
  weekdays TEXT[] NOT NULL DEFAULT '{}',
  month_day TEXT,
  due_offset_days INTEGER NOT NULL CHECK (due_offset_days BETWEEN 0 AND 365),
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused','archived')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, request_id),
  UNIQUE (owner_key, id),
  CONSTRAINT recurrences_date_order_ck CHECK (end_date IS NULL OR end_date >= start_date),
  CONSTRAINT recurrences_template_mode_ck CHECK (mode = template_kind),
  CONSTRAINT recurrences_target_pair_ck CHECK (
    (target_project_id IS NULL AND target_project_version IS NULL)
    OR (target_project_id IS NOT NULL AND target_project_version IS NOT NULL AND target_project_version > 0)
  ),
  CONSTRAINT recurrences_weekdays_ck CHECK (
    momentum_recurrence_weekdays_valid(weekdays)
    AND (
      (frequency = 'weekly' AND cardinality(weekdays) > 0 AND month_day IS NULL)
      OR (frequency = 'daily' AND cardinality(weekdays) = 0 AND month_day IS NULL)
      OR (frequency = 'monthly' AND cardinality(weekdays) = 0 AND month_day IS NOT NULL)
    )
  ),
  CONSTRAINT recurrences_month_day_ck CHECK (
    month_day IS NULL
    OR month_day = 'last'
    OR month_day ~ '^(?:[1-9]|[12][0-9]|3[01])$'
  ),
  CONSTRAINT recurrences_owner_target_project_fk
    FOREIGN KEY (owner_key, target_project_id)
    REFERENCES projects (owner_key, id)
);

CREATE INDEX recurrences_owner_state_start_idx
  ON recurrences (owner_key, state, start_date, id);

CREATE TABLE recurrence_occurrences (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  recurrence_id UUID NOT NULL,
  occurrence_key TEXT NOT NULL CHECK (length(btrim(occurrence_key)) > 0),
  original_scheduled_on DATE NOT NULL CHECK (original_scheduled_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  effective_scheduled_on DATE NOT NULL CHECK (effective_scheduled_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  effective_due_on DATE NOT NULL CHECK (effective_due_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  state TEXT NOT NULL CHECK (state IN ('pending','materialized','skipped')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  instance_project_id UUID,
  instance_quest_id UUID,
  generated_project_request_id UUID,
  generated_quest_request_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, id),
  UNIQUE (owner_key, recurrence_id, occurrence_key),
  CONSTRAINT recurrence_occurrences_due_order_ck
    CHECK (effective_due_on >= effective_scheduled_on),
  CONSTRAINT recurrence_occurrences_pending_shape_ck CHECK (
    (
      state IN ('pending','skipped')
      AND instance_project_id IS NULL
      AND instance_quest_id IS NULL
      AND generated_project_request_id IS NULL
      AND generated_quest_request_id IS NULL
    )
    OR state = 'materialized'
  ),
  CONSTRAINT recurrence_occurrences_instance_pair_ck CHECK (
    num_nonnulls(instance_project_id, instance_quest_id) <= 1
  ),
  CONSTRAINT recurrence_occurrences_generated_pair_ck CHECK (
    num_nonnulls(generated_project_request_id, generated_quest_request_id) <= 1
  ),
  CONSTRAINT recurrence_occurrences_owner_recurrence_fk
    FOREIGN KEY (owner_key, recurrence_id)
    REFERENCES recurrences (owner_key, id),
  CONSTRAINT recurrence_occurrences_owner_project_fk
    FOREIGN KEY (owner_key, instance_project_id)
    REFERENCES projects (owner_key, id),
  CONSTRAINT recurrence_occurrences_owner_quest_fk
    FOREIGN KEY (owner_key, instance_quest_id)
    REFERENCES quests (owner_key, id)
);

CREATE UNIQUE INDEX recurrence_occurrences_effective_date_uq
  ON recurrence_occurrences (owner_key, recurrence_id, effective_scheduled_on)
  WHERE state IN ('pending','materialized');
CREATE INDEX recurrence_occurrences_owner_due_idx
  ON recurrence_occurrences (owner_key, state, effective_due_on, id);

ALTER TABLE projects
  ADD COLUMN recurrence_id UUID,
  ADD COLUMN recurrence_occurrence_key TEXT,
  ADD COLUMN recurrence_generated_request_id UUID;
ALTER TABLE quests
  ADD COLUMN recurrence_id UUID,
  ADD COLUMN recurrence_occurrence_key TEXT,
  ADD COLUMN recurrence_generated_request_id UUID;

ALTER TABLE projects
  ADD CONSTRAINT projects_recurrence_provenance_ck CHECK (
    (recurrence_id IS NULL AND recurrence_occurrence_key IS NULL AND recurrence_generated_request_id IS NULL)
    OR (recurrence_id IS NOT NULL AND recurrence_occurrence_key IS NOT NULL AND recurrence_generated_request_id IS NOT NULL)
  ),
  ADD CONSTRAINT projects_owner_recurrence_occurrence_fk
    FOREIGN KEY (owner_key, recurrence_id, recurrence_occurrence_key)
    REFERENCES recurrence_occurrences (owner_key, recurrence_id, occurrence_key)
    DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE quests
  ADD CONSTRAINT quests_recurrence_provenance_ck CHECK (
    (recurrence_id IS NULL AND recurrence_occurrence_key IS NULL AND recurrence_generated_request_id IS NULL)
    OR (recurrence_id IS NOT NULL AND recurrence_occurrence_key IS NOT NULL AND recurrence_generated_request_id IS NOT NULL)
  ),
  ADD CONSTRAINT quests_owner_recurrence_occurrence_fk
    FOREIGN KEY (owner_key, recurrence_id, recurrence_occurrence_key)
    REFERENCES recurrence_occurrences (owner_key, recurrence_id, occurrence_key)
    DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX projects_recurrence_provenance_idx
  ON projects (owner_key, recurrence_id, recurrence_occurrence_key);
CREATE INDEX quests_recurrence_provenance_idx
  ON quests (owner_key, recurrence_id, recurrence_occurrence_key);

CREATE TABLE recurrence_receipts (
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL,
  command TEXT NOT NULL CHECK (command IN ('create','materialize','skip','reschedule','series_update')),
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  normalized_payload JSONB NOT NULL CHECK (jsonb_typeof(normalized_payload) = 'object'),
  result_json JSONB NOT NULL CHECK (jsonb_typeof(result_json) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, request_id)
);

CREATE TABLE recurrence_events (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  recurrence_id UUID NOT NULL,
  occurrence_id UUID,
  request_id UUID NOT NULL,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'recurrence_created',
      'recurrence_occurrence_materialized',
      'recurrence_occurrence_skipped',
      'recurrence_occurrence_rescheduled',
      'recurrence_series_updated'
    )
  ),
  recurrence_version INTEGER NOT NULL CHECK (recurrence_version > 0),
  occurrence_version INTEGER CHECK (occurrence_version IS NULL OR occurrence_version > 0),
  instance_version INTEGER CHECK (instance_version IS NULL OR instance_version > 0),
  original_scheduled_on DATE,
  previous_effective_scheduled_on DATE,
  effective_scheduled_on DATE,
  previous_effective_due_on DATE,
  effective_due_on DATE,
  template_id UUID NOT NULL,
  template_kind TEXT NOT NULL CHECK (template_kind IN ('project','quest')),
  template_version INTEGER NOT NULL CHECK (template_version > 0),
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  details JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, request_id, event_type),
  CONSTRAINT recurrence_events_shape_ck CHECK (
    (
      event_type IN ('recurrence_created','recurrence_series_updated')
      AND occurrence_id IS NULL
      AND occurrence_version IS NULL
      AND original_scheduled_on IS NULL
      AND previous_effective_scheduled_on IS NULL
      AND effective_scheduled_on IS NULL
      AND previous_effective_due_on IS NULL
      AND effective_due_on IS NULL
    )
    OR (
      event_type IN (
        'recurrence_occurrence_materialized',
        'recurrence_occurrence_skipped',
        'recurrence_occurrence_rescheduled'
      )
      AND occurrence_id IS NOT NULL
      AND occurrence_version IS NOT NULL
      AND original_scheduled_on IS NOT NULL
      AND effective_scheduled_on IS NOT NULL
      AND effective_due_on IS NOT NULL
    )
  ),
  CONSTRAINT recurrence_events_owner_receipt_fk
    FOREIGN KEY (owner_key, request_id)
    REFERENCES recurrence_receipts (owner_key, request_id),
  CONSTRAINT recurrence_events_owner_recurrence_fk
    FOREIGN KEY (owner_key, recurrence_id)
    REFERENCES recurrences (owner_key, id),
  CONSTRAINT recurrence_events_owner_occurrence_fk
    FOREIGN KEY (owner_key, occurrence_id)
    REFERENCES recurrence_occurrences (owner_key, id)
);
CREATE INDEX recurrence_events_owner_recurrence_created_idx
  ON recurrence_events (owner_key, recurrence_id, created_at, id);

CREATE OR REPLACE FUNCTION momentum_recurrence_template_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.template_kind = 'project' THEN
    IF NOT EXISTS (
      SELECT 1 FROM project_templates
      WHERE owner_key=NEW.owner_key AND id=NEW.template_id
        AND version=NEW.template_version
    ) THEN
      RAISE EXCEPTION 'recurrence template is missing or owner/version mismatched'
        USING ERRCODE='23503';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1 FROM quest_templates
      WHERE owner_key=NEW.owner_key AND id=NEW.template_id
        AND version=NEW.template_version
    ) THEN
      RAISE EXCEPTION 'recurrence template is missing or owner/version mismatched'
        USING ERRCODE='23503';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER recurrences_template_guard
BEFORE INSERT OR UPDATE OF owner_key, template_id, template_kind, template_version
ON recurrences
FOR EACH ROW
EXECUTE FUNCTION momentum_recurrence_template_guard();

CREATE OR REPLACE FUNCTION momentum_recurrence_occurrence_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  recurrence_mode TEXT;
  active_run BOOLEAN;
BEGIN
  IF TG_OP='UPDATE' AND (
    NEW.owner_key IS DISTINCT FROM OLD.owner_key
    OR NEW.recurrence_id IS DISTINCT FROM OLD.recurrence_id
    OR NEW.occurrence_key IS DISTINCT FROM OLD.occurrence_key
    OR NEW.original_scheduled_on IS DISTINCT FROM OLD.original_scheduled_on
  ) THEN
    RAISE EXCEPTION 'occurrence identity and original date are immutable'
      USING ERRCODE='55000';
  END IF;

  SELECT mode INTO recurrence_mode
  FROM recurrences
  WHERE owner_key=NEW.owner_key AND id=NEW.recurrence_id;
  IF recurrence_mode IS NULL THEN
    RAISE EXCEPTION 'occurrence recurrence is missing or owner mismatched'
      USING ERRCODE='23503';
  END IF;

  IF NEW.state IN ('pending','skipped') AND (
    NEW.instance_project_id IS NOT NULL
    OR NEW.instance_quest_id IS NOT NULL
    OR NEW.generated_project_request_id IS NOT NULL
    OR NEW.generated_quest_request_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'pending or skipped occurrence cannot retain generated instance'
      USING ERRCODE='23514';
  END IF;
  IF NEW.state='materialized' AND (
    (recurrence_mode='project' AND NEW.instance_project_id IS NULL)
    OR (recurrence_mode='project' AND NEW.instance_quest_id IS NOT NULL)
    OR (recurrence_mode='project' AND NEW.generated_project_request_id IS NULL)
    OR (recurrence_mode='project' AND NEW.generated_quest_request_id IS NOT NULL)
    OR (recurrence_mode='quest' AND NEW.instance_quest_id IS NULL)
    OR (recurrence_mode='quest' AND NEW.instance_project_id IS NOT NULL)
    OR (recurrence_mode='quest' AND NEW.generated_quest_request_id IS NULL)
    OR (recurrence_mode='quest' AND NEW.generated_project_request_id IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'materialized occurrence instance does not match recurrence mode'
      USING ERRCODE='23514';
  END IF;

  IF TG_OP='UPDATE'
     AND OLD.state='materialized'
     AND NEW.instance_quest_id IS NOT NULL
     AND (
       NEW.effective_scheduled_on IS DISTINCT FROM OLD.effective_scheduled_on
       OR NEW.effective_due_on IS DISTINCT FROM OLD.effective_due_on
     ) THEN
    PERFORM 1 FROM quests
    WHERE owner_key=NEW.owner_key AND id=NEW.instance_quest_id
    FOR UPDATE;
    SELECT EXISTS (
      SELECT 1 FROM agent_runs
      WHERE owner_key=NEW.owner_key AND quest_id=NEW.instance_quest_id
        AND (
          status IN ('queued','running','awaiting_approval')
          OR (status='completed' AND review_state='pending')
        )
    ) INTO active_run;
    IF active_run THEN
      RAISE EXCEPTION 'materialized quest has an active run'
        USING ERRCODE='55000';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER recurrence_occurrences_guard
BEFORE INSERT OR UPDATE
ON recurrence_occurrences
FOR EACH ROW
EXECUTE FUNCTION momentum_recurrence_occurrence_guard();

CREATE OR REPLACE FUNCTION momentum_recurrence_events_append_only()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'recurrence events are append-only'
    USING ERRCODE='55000';
END
$$;

CREATE TRIGGER recurrence_events_append_only_guard
BEFORE UPDATE OR DELETE
ON recurrence_events
FOR EACH ROW
EXECUTE FUNCTION momentum_recurrence_events_append_only();
