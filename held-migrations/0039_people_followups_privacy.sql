-- M25-03: durable follow-up state, historical snapshots, and action receipts.
-- This migration is intentionally additive. The authoritative ledger owns the
-- number 0035; it is held until the M25 follow-up DAL is approved.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE person_interactions
  ADD COLUMN IF NOT EXISTS follow_up_status TEXT,
  ADD COLUMN IF NOT EXISTS follow_up_snoozed_until DATE,
  ADD COLUMN IF NOT EXISTS follow_up_completed_at TIMESTAMPTZ;

-- Derive each projection from its own existing date. A dated interaction is
-- pending; an undated interaction has no active follow-up.
UPDATE person_interactions
SET follow_up_status = CASE
      WHEN follow_up_on IS NULL THEN 'none'
      ELSE 'pending'
    END,
    follow_up_snoozed_until = NULL,
    follow_up_completed_at = NULL
WHERE follow_up_status IS NULL;

ALTER TABLE person_interactions
  ALTER COLUMN follow_up_status SET DEFAULT 'none',
  ALTER COLUMN follow_up_status SET NOT NULL;

ALTER TABLE person_interactions
  ADD CONSTRAINT person_interactions_follow_up_state_ck CHECK (
    (follow_up_status = 'none' AND follow_up_on IS NULL
      AND follow_up_snoozed_until IS NULL AND follow_up_completed_at IS NULL)
    OR (follow_up_status = 'pending' AND follow_up_on IS NOT NULL
      AND follow_up_snoozed_until IS NULL AND follow_up_completed_at IS NULL)
    OR (follow_up_status = 'snoozed' AND follow_up_on IS NOT NULL
      AND follow_up_snoozed_until IS NOT NULL
      AND follow_up_completed_at IS NULL)
    OR (follow_up_status = 'completed' AND follow_up_on IS NOT NULL
      AND follow_up_snoozed_until IS NULL
      AND follow_up_completed_at IS NOT NULL)
  );

ALTER TABLE person_interaction_versions
  ADD COLUMN IF NOT EXISTS follow_up_status TEXT,
  ADD COLUMN IF NOT EXISTS follow_up_snoozed_until DATE,
  ADD COLUMN IF NOT EXISTS follow_up_completed_at TIMESTAMPTZ;

-- Historical snapshots keep their historical follow_up_on value. Never copy
-- the current projection into older versions.
UPDATE person_interaction_versions
SET follow_up_status = CASE
      WHEN follow_up_on IS NULL THEN 'none'
      ELSE 'pending'
    END,
    follow_up_snoozed_until = NULL,
    follow_up_completed_at = NULL
WHERE follow_up_status IS NULL;

ALTER TABLE person_interaction_versions
  ALTER COLUMN follow_up_status SET DEFAULT 'none',
  ALTER COLUMN follow_up_status SET NOT NULL;

ALTER TABLE person_interaction_versions
  ADD CONSTRAINT person_interaction_versions_follow_up_state_ck CHECK (
    (follow_up_status = 'none' AND follow_up_on IS NULL
      AND follow_up_snoozed_until IS NULL AND follow_up_completed_at IS NULL)
    OR (follow_up_status = 'pending' AND follow_up_on IS NOT NULL
      AND follow_up_snoozed_until IS NULL AND follow_up_completed_at IS NULL)
    OR (follow_up_status = 'snoozed' AND follow_up_on IS NOT NULL
      AND follow_up_snoozed_until IS NOT NULL
      AND follow_up_completed_at IS NULL)
    OR (follow_up_status = 'completed' AND follow_up_on IS NOT NULL
      AND follow_up_snoozed_until IS NULL
      AND follow_up_completed_at IS NOT NULL)
  );

ALTER TABLE person_interaction_versions
  ADD CONSTRAINT person_interaction_versions_owner_interaction_version_uq
    UNIQUE (owner_key, interaction_id, version);

-- Composite keys make the owner/person/interaction identity a database fact,
-- rather than only a DAL convention.
ALTER TABLE people
  ADD CONSTRAINT people_owner_id_uq UNIQUE (owner_key, id);
ALTER TABLE person_interactions
  ADD CONSTRAINT person_interactions_owner_person_id_uq
    UNIQUE (owner_key, person_id, id);

CREATE TABLE person_follow_up_actions (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  person_id UUID NOT NULL,
  interaction_id UUID NOT NULL,
  request_id UUID NOT NULL UNIQUE,
  action TEXT NOT NULL CHECK (action IN ('snooze', 'complete', 'reschedule')),
  expected_version INTEGER NOT NULL CHECK (expected_version > 0),
  expected_follow_up_on DATE,
  expected_snoozed_until DATE,
  requested_follow_up_on DATE,
  requested_snoozed_until DATE,
  resulting_version INTEGER NOT NULL CHECK (resulting_version > 0),
  from_status TEXT NOT NULL CHECK (
    from_status IN ('none', 'pending', 'snoozed', 'completed')
  ),
  to_status TEXT NOT NULL CHECK (
    to_status IN ('none', 'pending', 'snoozed', 'completed')
  ),
  from_follow_up_on DATE,
  to_follow_up_on DATE,
  snoozed_until DATE,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  result_checksum TEXT NOT NULL CHECK (result_checksum ~ '^[a-f0-9]{64}$'),
  result_created_at TIMESTAMPTZ NOT NULL,
  result_updated_at TIMESTAMPTZ NOT NULL,
  calendar_on DATE NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT person_follow_up_actions_person_fk
    FOREIGN KEY (owner_key, person_id)
    REFERENCES people (owner_key, id) ON DELETE RESTRICT,
  CONSTRAINT person_follow_up_actions_interaction_fk
    FOREIGN KEY (owner_key, person_id, interaction_id)
    REFERENCES person_interactions (owner_key, person_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT person_follow_up_actions_version_pair_ck CHECK (
    resulting_version = expected_version + 1
  ),
  CONSTRAINT person_follow_up_actions_snapshot_fk
    FOREIGN KEY (owner_key, interaction_id, resulting_version)
    REFERENCES person_interaction_versions (owner_key, interaction_id, version)
    ON DELETE RESTRICT,
  CONSTRAINT person_follow_up_actions_interaction_version_uq
    UNIQUE (owner_key, interaction_id, resulting_version)
);

CREATE INDEX person_follow_up_actions_interaction_idx
  ON person_follow_up_actions (owner_key, interaction_id, resulting_version);

CREATE OR REPLACE FUNCTION m25_is_follow_up_writer()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
AS $$
  SELECT current_setting('momentum.follow_up_writer', true) IN ('m25', 'm25_restore')
$$;

-- The pre-M25 writer may continue ordinary metadata edits. It cannot create or
-- change follow-up semantics without the explicit M25 writer marker.
CREATE FUNCTION m25_follow_up_date(p_instant TIMESTAMPTZ, p_zone TEXT)
RETURNS DATE
LANGUAGE SQL
STABLE
AS $$
  SELECT (p_instant AT TIME ZONE p_zone)::date
$$;

CREATE OR REPLACE FUNCTION m25_guard_legacy_follow_up_write()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF m25_is_follow_up_writer() THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.follow_up_on IS NOT NULL THEN
    RAISE EXCEPTION 'legacy follow-up date write rejected; use an M25 action'
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND (
    NEW.follow_up_on IS DISTINCT FROM OLD.follow_up_on OR
    NEW.follow_up_status IS DISTINCT FROM OLD.follow_up_status OR
    NEW.follow_up_snoozed_until IS DISTINCT FROM OLD.follow_up_snoozed_until OR
    NEW.follow_up_completed_at IS DISTINCT FROM OLD.follow_up_completed_at
  ) THEN
    RAISE EXCEPTION 'legacy follow-up state write rejected; use an M25 action'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION m25_preserve_legacy_snapshot_follow_up()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  current_row RECORD;
BEGIN
  IF m25_is_follow_up_writer() THEN
    RETURN NEW;
  END IF;
  SELECT follow_up_on, follow_up_status, follow_up_snoozed_until,
         follow_up_completed_at
    INTO current_row
    FROM person_interactions
   WHERE id = NEW.interaction_id AND owner_key = NEW.owner_key;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'snapshot parent missing';
  END IF;
  IF NEW.follow_up_on IS DISTINCT FROM current_row.follow_up_on THEN
    RAISE EXCEPTION 'legacy follow-up date write rejected; use an M25 action'
      USING ERRCODE = '55000';
  END IF;
  NEW.follow_up_on = current_row.follow_up_on;
  NEW.follow_up_status = current_row.follow_up_status;
  NEW.follow_up_snoozed_until = current_row.follow_up_snoozed_until;
  NEW.follow_up_completed_at = current_row.follow_up_completed_at;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS m25_legacy_follow_up_guard ON person_interactions;
CREATE TRIGGER m25_legacy_follow_up_guard
BEFORE INSERT OR UPDATE OF follow_up_on, follow_up_status,
  follow_up_snoozed_until, follow_up_completed_at
ON person_interactions
FOR EACH ROW EXECUTE FUNCTION m25_guard_legacy_follow_up_write();

DROP TRIGGER IF EXISTS m25_legacy_snapshot_follow_up_guard
  ON person_interaction_versions;
CREATE TRIGGER m25_legacy_snapshot_follow_up_guard
BEFORE INSERT ON person_interaction_versions
FOR EACH ROW EXECUTE FUNCTION m25_preserve_legacy_snapshot_follow_up();

CREATE OR REPLACE FUNCTION m25_follow_up_checksum_text(p_value TEXT)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_value IS NULL THEN '-1:'
    ELSE octet_length(p_value)::text || ':' || p_value
  END
$$;

CREATE OR REPLACE FUNCTION m25_follow_up_snapshot_checksum(
  p_owner_key TEXT,
  p_person_id UUID,
  p_interaction_id UUID,
  p_version INTEGER,
  p_occurred_at TIMESTAMPTZ,
  p_summary TEXT,
  p_channel TEXT,
  p_follow_up_on DATE,
  p_follow_up_status TEXT,
  p_follow_up_snoozed_until DATE,
  p_follow_up_completed_at TIMESTAMPTZ,
  p_source_item_id UUID,
  p_source_item_version INTEGER
)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
AS $$
  SELECT encode(
    digest(
      'channel=' || m25_follow_up_checksum_text(p_channel) ||
      '|followUpCompletedAt=' || m25_follow_up_checksum_text(
        CASE WHEN p_follow_up_completed_at IS NULL THEN NULL
        ELSE to_char(p_follow_up_completed_at AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END) ||
      '|followUpOn=' || m25_follow_up_checksum_text(
        CASE WHEN p_follow_up_on IS NULL THEN NULL
        ELSE to_char(p_follow_up_on, 'YYYY-MM-DD') END) ||
      '|followUpSnoozedUntil=' || m25_follow_up_checksum_text(
        CASE WHEN p_follow_up_snoozed_until IS NULL THEN NULL
        ELSE to_char(p_follow_up_snoozed_until, 'YYYY-MM-DD') END) ||
      '|followUpStatus=' || m25_follow_up_checksum_text(p_follow_up_status) ||
      '|id=' || m25_follow_up_checksum_text(p_interaction_id::text) ||
      '|occurredAt=' || m25_follow_up_checksum_text(
        to_char(p_occurred_at AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ||
      '|ownerKey=' || m25_follow_up_checksum_text(p_owner_key) ||
      '|personId=' || m25_follow_up_checksum_text(p_person_id::text) ||
      '|sourceItemId=' || m25_follow_up_checksum_text(p_source_item_id::text) ||
      '|sourceItemVersion=' || m25_follow_up_checksum_text(p_source_item_version::text) ||
      '|summary=' || m25_follow_up_checksum_text(p_summary) ||
      '|version=' || m25_follow_up_checksum_text(p_version::text),
      'sha256'
    ),
    'hex'
  )
$$;

CREATE OR REPLACE FUNCTION m25_validate_follow_up_action()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  current_row RECORD;
  previous_row RECORD;
  result_row RECORD;
  restoring BOOLEAN := COALESCE(
    current_setting('momentum.follow_up_writer', true) = 'm25_restore', FALSE
  );
BEGIN
  IF NOT restoring AND NEW.calendar_on IS DISTINCT FROM m25_follow_up_date(
    transaction_timestamp(),
    COALESCE(NULLIF(current_setting('momentum.follow_up_timezone', true), ''), 'UTC')
  ) THEN
    RAISE EXCEPTION 'follow-up receipt calendar date does not match the workspace date'
      USING ERRCODE = '23514';
  END IF;
  -- Direct writers must publish the receipt while the projection still has
  -- the expected version. The DAL performs the final CAS update afterwards.
  SELECT version
    INTO current_row
    FROM person_interactions
   WHERE owner_key = NEW.owner_key
     AND person_id = NEW.person_id
     AND id = NEW.interaction_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'follow-up action interaction is missing'
      USING ERRCODE = '23503';
  END IF;
  IF (restoring AND current_row.version < NEW.resulting_version)
     OR (NOT restoring AND current_row.version IS DISTINCT FROM NEW.expected_version)
  THEN
    RAISE EXCEPTION 'follow-up action current projection version does not match expected version'
      USING ERRCODE = '40001';
  END IF;

  SELECT version, occurred_at, summary, channel, follow_up_on,
         follow_up_status, follow_up_snoozed_until, follow_up_completed_at,
         source_item_id, source_item_version
    INTO previous_row
    FROM person_interaction_versions
   WHERE owner_key = NEW.owner_key
     AND interaction_id = NEW.interaction_id
     AND version = NEW.expected_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'follow-up action predecessor snapshot is missing'
      USING ERRCODE = '23503';
  END IF;

  SELECT version, occurred_at, summary, channel, follow_up_on,
         follow_up_status, follow_up_snoozed_until, follow_up_completed_at,
         source_item_id, source_item_version
    INTO result_row
    FROM person_interaction_versions
   WHERE owner_key = NEW.owner_key
     AND interaction_id = NEW.interaction_id
     AND version = NEW.resulting_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'follow-up action result snapshot is missing'
      USING ERRCODE = '23503';
  END IF;

  IF NEW.from_status IS DISTINCT FROM previous_row.follow_up_status
     OR NEW.from_follow_up_on IS DISTINCT FROM previous_row.follow_up_on
     OR NEW.expected_follow_up_on IS DISTINCT FROM previous_row.follow_up_on
     OR NEW.expected_snoozed_until IS DISTINCT FROM previous_row.follow_up_snoozed_until
     OR NEW.to_status IS DISTINCT FROM result_row.follow_up_status
     OR NEW.to_follow_up_on IS DISTINCT FROM result_row.follow_up_on
     OR NEW.snoozed_until IS DISTINCT FROM result_row.follow_up_snoozed_until
     OR result_row.occurred_at IS DISTINCT FROM previous_row.occurred_at
     OR result_row.summary IS DISTINCT FROM previous_row.summary
     OR result_row.channel IS DISTINCT FROM previous_row.channel
     OR result_row.source_item_id IS DISTINCT FROM previous_row.source_item_id
     OR result_row.source_item_version IS DISTINCT FROM previous_row.source_item_version
  THEN
    RAISE EXCEPTION 'follow-up action transition does not match snapshots'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.action = 'snooze' THEN
    IF previous_row.follow_up_status NOT IN ('pending', 'snoozed')
       OR NEW.to_status <> 'snoozed'
       OR NEW.requested_snoozed_until IS NULL
       OR NEW.requested_snoozed_until IS DISTINCT FROM NEW.snoozed_until
       OR NEW.requested_follow_up_on IS NOT NULL
       OR NEW.requested_snoozed_until <= NEW.calendar_on
       OR result_row.follow_up_on IS DISTINCT FROM previous_row.follow_up_on
    THEN
      RAISE EXCEPTION 'invalid snooze action transition' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.action = 'complete' THEN
    IF previous_row.follow_up_status NOT IN ('pending', 'snoozed')
       OR NEW.to_status <> 'completed'
       OR NEW.requested_follow_up_on IS NOT NULL
       OR NEW.requested_snoozed_until IS NOT NULL
       OR result_row.follow_up_completed_at IS DISTINCT FROM NEW.recorded_at
       OR result_row.follow_up_on IS DISTINCT FROM previous_row.follow_up_on
    THEN
      RAISE EXCEPTION 'invalid complete action transition' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.action = 'reschedule' THEN
    IF NEW.to_status <> 'pending'
       OR NEW.requested_follow_up_on IS NULL
       OR NEW.requested_follow_up_on IS DISTINCT FROM NEW.to_follow_up_on
       OR NEW.requested_snoozed_until IS NOT NULL
       OR NEW.requested_follow_up_on < NEW.calendar_on
    THEN
      RAISE EXCEPTION 'invalid reschedule action transition' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.result_checksum <> m25_follow_up_snapshot_checksum(
    NEW.owner_key,
    NEW.person_id,
    NEW.interaction_id,
    result_row.version,
    result_row.occurred_at,
    result_row.summary,
    result_row.channel,
    result_row.follow_up_on,
    result_row.follow_up_status,
    result_row.follow_up_snoozed_until,
    result_row.follow_up_completed_at,
    result_row.source_item_id,
    result_row.source_item_version
  ) THEN
    RAISE EXCEPTION 'follow-up action result checksum does not match snapshot'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER person_follow_up_actions_validate
BEFORE INSERT ON person_follow_up_actions
FOR EACH ROW EXECUTE FUNCTION m25_validate_follow_up_action();

CREATE OR REPLACE FUNCTION m25_follow_up_actions_append_only()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'person_follow_up_actions is append-only'
    USING ERRCODE = '55000';
END
$$;

CREATE TRIGGER person_follow_up_actions_no_update
BEFORE UPDATE ON person_follow_up_actions
FOR EACH ROW EXECUTE FUNCTION m25_follow_up_actions_append_only();

CREATE TRIGGER person_follow_up_actions_no_delete
BEFORE DELETE ON person_follow_up_actions
FOR EACH ROW EXECUTE FUNCTION m25_follow_up_actions_append_only();


-- People grants must be explicitly enabled on the Guide through its own path.
ALTER TABLE agent_grants DROP CONSTRAINT agent_grants_capability_id_check;
ALTER TABLE agent_grants ADD CONSTRAINT agent_grants_capability_id_check CHECK (
  capability_id IN (
    'web_research', 'read_library', 'write_draft', 'code_workspace', 'browser',
    'external_action', 'read_people'
  )
);
