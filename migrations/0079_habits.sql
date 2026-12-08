CREATE TABLE habits (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  request_id UUID NOT NULL,
  title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  weekdays TEXT[] NOT NULL DEFAULT ARRAY['SU','MO','TU','WE','TH','FR','SA']::TEXT[],
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','archived')),
  archived_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, id),
  UNIQUE (owner_key, request_id),
  CONSTRAINT habits_weekdays_ck CHECK (
    cardinality(weekdays) BETWEEN 1 AND 7
    AND momentum_recurrence_weekdays_valid(weekdays)
  ),
  CONSTRAINT habits_archive_state_ck CHECK (
    (state = 'active' AND archived_at IS NULL)
    OR (state = 'archived' AND archived_at IS NOT NULL)
  )
);

CREATE INDEX habits_owner_state_created_idx
  ON habits (owner_key, state, created_at, id);

CREATE TABLE habit_check_ins (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  habit_id UUID NOT NULL,
  check_in_date DATE NOT NULL CHECK (
    check_in_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
  ),
  completed BOOLEAN NOT NULL DEFAULT TRUE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, id),
  UNIQUE (owner_key, habit_id, check_in_date),
  CONSTRAINT habit_check_ins_owner_habit_fk
    FOREIGN KEY (owner_key, habit_id)
    REFERENCES habits (owner_key, id)
);

CREATE INDEX habit_check_ins_owner_date_idx
  ON habit_check_ins (owner_key, check_in_date, habit_id);

CREATE TRIGGER offline_sync_habit_capture
AFTER INSERT OR UPDATE OR DELETE ON habits
FOR EACH ROW EXECUTE FUNCTION momentum_offline_sync_capture('habit','id','version');

CREATE TRIGGER offline_sync_habit_check_in_capture
AFTER INSERT OR UPDATE OR DELETE ON habit_check_ins
FOR EACH ROW EXECUTE FUNCTION momentum_offline_sync_capture('habit_check_in','id','version');
