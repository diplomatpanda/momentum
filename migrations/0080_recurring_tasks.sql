-- Recurring tasks are a separate domain from generated tasks and project sequences.
CREATE TABLE recurring_tasks (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  request_id UUID NOT NULL,
  title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  project_id UUID,
  quest_group_id UUID,
  legacy_recurrence_id UUID UNIQUE,
  legacy_template_id UUID,
  legacy_template_version INTEGER,
  timezone TEXT NOT NULL CHECK (length(btrim(timezone)) > 0),
  start_date DATE NOT NULL CHECK (start_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  end_date DATE CHECK (end_date IS NULL OR end_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  frequency TEXT NOT NULL CHECK (frequency IN ('daily','weekly','monthly')),
  schedule_interval INTEGER NOT NULL CHECK (schedule_interval BETWEEN 1 AND 365),
  weekdays TEXT[] NOT NULL DEFAULT '{}',
  month_day TEXT,
  due_offset_days INTEGER NOT NULL CHECK (due_offset_days BETWEEN 0 AND 365),
  state TEXT NOT NULL DEFAULT 'waiting_to_schedule'
    CHECK (state IN ('waiting_to_schedule','needs_doing','archived')),
  archived_from_state TEXT CHECK (
    archived_from_state IS NULL OR archived_from_state IN ('waiting_to_schedule','needs_doing')
  ),
  archived_at TIMESTAMPTZ,
  last_satisfied_on DATE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, id),
  UNIQUE (owner_key, request_id),
  CONSTRAINT recurring_tasks_date_order_ck CHECK (end_date IS NULL OR end_date >= start_date),
  CONSTRAINT recurring_tasks_template_pair_ck CHECK (
    (legacy_template_id IS NULL AND legacy_template_version IS NULL)
    OR (legacy_template_id IS NOT NULL AND legacy_template_version > 0)
  ),
  CONSTRAINT recurring_tasks_weekdays_ck CHECK (
    momentum_recurrence_weekdays_valid(weekdays)
    AND (
      (frequency = 'weekly' AND cardinality(weekdays) > 0 AND month_day IS NULL)
      OR (frequency = 'daily' AND cardinality(weekdays) = 0 AND month_day IS NULL)
      OR (frequency = 'monthly' AND cardinality(weekdays) = 0 AND month_day IS NOT NULL)
    )
  ),
  CONSTRAINT recurring_tasks_month_day_ck CHECK (
    month_day IS NULL OR month_day = 'last' OR month_day ~ '^(?:[1-9]|[12][0-9]|3[01])$'
  ),
  CONSTRAINT recurring_tasks_archive_state_ck CHECK (
    (state = 'archived' AND archived_at IS NOT NULL AND archived_from_state IS NOT NULL)
    OR (state <> 'archived' AND archived_at IS NULL AND archived_from_state IS NULL)
  ),
  CONSTRAINT recurring_tasks_owner_project_fk
    FOREIGN KEY (owner_key, project_id) REFERENCES projects (owner_key, id) ON DELETE RESTRICT,
  CONSTRAINT recurring_tasks_owner_quest_group_fk
    FOREIGN KEY (owner_key, quest_group_id) REFERENCES quest_groups (owner_key, id) ON DELETE RESTRICT
);

CREATE INDEX recurring_tasks_owner_state_created_idx
  ON recurring_tasks (owner_key, state, created_at, id);
CREATE INDEX recurring_tasks_legacy_recurrence_idx
  ON recurring_tasks (owner_key, legacy_recurrence_id)
  WHERE legacy_recurrence_id IS NOT NULL;

CREATE TABLE recurring_task_occurrences (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  recurring_task_id UUID NOT NULL,
  occurrence_key TEXT NOT NULL CHECK (length(btrim(occurrence_key)) BETWEEN 1 AND 200),
  scheduled_on DATE NOT NULL CHECK (scheduled_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  due_on DATE NOT NULL CHECK (due_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  state TEXT NOT NULL CHECK (state IN ('needs_doing','complete')),
  completed_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, id),
  UNIQUE (owner_key, recurring_task_id, occurrence_key),
  CONSTRAINT recurring_task_occurrences_due_order_ck CHECK (due_on >= scheduled_on),
  CONSTRAINT recurring_task_occurrences_complete_ck CHECK (
    (state = 'needs_doing' AND completed_at IS NULL)
    OR (state = 'complete' AND completed_at IS NOT NULL)
  ),
  CONSTRAINT recurring_task_occurrences_owner_task_fk
    FOREIGN KEY (owner_key, recurring_task_id) REFERENCES recurring_tasks (owner_key, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX recurring_task_occurrences_one_open_uq
  ON recurring_task_occurrences (owner_key, recurring_task_id)
  WHERE state = 'needs_doing';
CREATE INDEX recurring_task_occurrences_owner_task_date_idx
  ON recurring_task_occurrences (owner_key, recurring_task_id, scheduled_on DESC, id);

CREATE TABLE recurring_task_receipts (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  request_id UUID NOT NULL,
  command TEXT NOT NULL CHECK (command IN ('create','update','complete','archive','restore')),
  task_id UUID NOT NULL,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  result_json JSONB NOT NULL CHECK (jsonb_typeof(result_json) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, request_id)
);

CREATE TRIGGER offline_sync_recurring_task_capture
AFTER INSERT OR UPDATE OR DELETE ON recurring_tasks
FOR EACH ROW EXECUTE FUNCTION momentum_offline_sync_capture('recurring_task','id','version');

CREATE TRIGGER offline_sync_recurring_task_occurrence_capture
AFTER INSERT OR UPDATE OR DELETE ON recurring_task_occurrences
FOR EACH ROW EXECUTE FUNCTION momentum_offline_sync_capture('recurring_task_occurrence','id','version');

-- Convert old quest-template routines to the new domain. Existing recurrence
-- occurrences/events and generated quest rows remain as immutable history.
INSERT INTO recurring_tasks (
  id, owner_key, request_id, title, project_id, legacy_recurrence_id,
  legacy_template_id, legacy_template_version, timezone, start_date, end_date,
  frequency, schedule_interval, weekdays, month_day, due_offset_days, state,
  archived_from_state, archived_at, last_satisfied_on, version, created_at, updated_at
)
SELECT
  gen_random_uuid(), r.owner_key, r.request_id, qt.title, r.target_project_id, r.id,
  r.template_id, r.template_version, r.timezone, r.start_date, r.end_date,
  r.frequency, r.interval, r.weekdays, r.month_day, r.due_offset_days,
  CASE WHEN r.state = 'active' THEN 'waiting_to_schedule' ELSE 'archived' END,
  CASE WHEN r.state = 'active' THEN NULL ELSE 'waiting_to_schedule' END,
  CASE WHEN r.state = 'active' THEN NULL ELSE COALESCE(r.updated_at, now()) END,
  (
    SELECT max(o.effective_scheduled_on)
    FROM recurrence_occurrences o
    LEFT JOIN quests q ON q.owner_key=o.owner_key AND q.id=o.instance_quest_id
    WHERE o.owner_key=r.owner_key AND o.recurrence_id=r.id
      AND (
        o.state='skipped'
        OR (o.state='materialized' AND (q.status='done' OR q.archived_at IS NOT NULL))
      )
  ),
  1, r.created_at, r.updated_at
FROM recurrences r
JOIN quest_templates qt ON qt.owner_key=r.owner_key AND qt.id=r.template_id
WHERE r.mode='quest'
ON CONFLICT (legacy_recurrence_id) DO NOTHING;


-- Move unfinished generated routine Tasks out of the active Task domain. Their
-- rows remain archived and linked to the legacy recurrence for history.
UPDATE quests q
SET archived_at=COALESCE(q.archived_at,now()),updated_at=now(),version=q.version+1
FROM recurrences r
WHERE r.owner_key=q.owner_key AND r.id=q.recurrence_id
  AND r.mode='quest' AND r.state='active'
  AND q.status<>'done' AND q.archived_at IS NULL;
