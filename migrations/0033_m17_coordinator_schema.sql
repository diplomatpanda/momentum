-- M17 coordinator schema draft, held until the authoritative 0028-0032
-- inventory is released and the coordinator compatibility marker is shipped.
-- This migration is schema/testing only: it adds no route, queue, worker,
-- provider, grant, or proposal-apply behavior.

-- Keep JSON shape enforcement in one immutable database predicate. This is
-- deliberately stronger than the fixture's TypeScript parser: JSON values
-- must retain their scalar types, source references have a fixed bounded
-- object shape, and no client can smuggle a string where a version belongs.
CREATE OR REPLACE FUNCTION m17_coordinator_scope_valid(value JSONB, include_kind BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  source_ref JSONB;
BEGIN
  IF jsonb_typeof(value) IS DISTINCT FROM 'object'
    OR jsonb_typeof(value->'goal') IS DISTINCT FROM 'string'
    OR char_length(value->>'goal') NOT BETWEEN 1 AND 2000
    OR btrim(value->>'goal') = ''
    OR jsonb_typeof(value->'sourceRefs') IS DISTINCT FROM 'array'
    OR (
      CASE
        WHEN jsonb_typeof(value->'sourceRefs') = 'array'
          THEN jsonb_array_length(value->'sourceRefs') > 5
        ELSE TRUE
      END
    )
    OR jsonb_typeof(value->'proposalVersion') IS DISTINCT FROM 'number'
    OR value->>'proposalVersion' !~ '^[1-9][0-9]*$'
    OR jsonb_typeof(value->'immutableArtifactChecksum') IS DISTINCT FROM 'string'
    OR value->>'immutableArtifactChecksum' !~ '^[a-f0-9]{64}$'
    OR jsonb_typeof(value->'selectionFingerprint') IS DISTINCT FROM 'string'
    OR value->>'selectionFingerprint' !~ '^[a-f0-9]{64}$'
    OR jsonb_typeof(value->'fixtureRevision') IS DISTINCT FROM 'string'
    OR value->>'fixtureRevision' <> 'm17-coordinator-fixture-v1'
    OR jsonb_typeof(value->'destination') IS DISTINCT FROM 'string'
    OR value->>'destination' <> 'mock'
    OR (include_kind AND (
      jsonb_typeof(value->'kind') IS DISTINCT FROM 'string'
      OR value->>'kind' <> 'assistant_coordinator'
    ))
    OR ((NOT include_kind) AND value ? 'kind')
    OR (include_kind AND
      (value - 'kind' - 'goal' - 'sourceRefs' - 'proposalVersion'
        - 'immutableArtifactChecksum' - 'selectionFingerprint'
        - 'fixtureRevision' - 'destination') <> '{}'::jsonb)
    OR ((NOT include_kind) AND
      (value - 'goal' - 'sourceRefs' - 'proposalVersion'
        - 'immutableArtifactChecksum' - 'selectionFingerprint'
        - 'fixtureRevision' - 'destination') <> '{}'::jsonb)
  THEN
    RETURN FALSE;
  END IF;

  FOR source_ref IN SELECT jsonb_array_elements(value->'sourceRefs') LOOP
    IF jsonb_typeof(source_ref) IS DISTINCT FROM 'object'
      OR (source_ref - 'kind' - 'id' - 'version' - 'checksum') <> '{}'::jsonb
      OR jsonb_typeof(source_ref->'kind') IS DISTINCT FROM 'string'
      OR source_ref->>'kind' NOT IN ('library', 'project_checkpoint', 'quest')
      OR jsonb_typeof(source_ref->'id') IS DISTINCT FROM 'string'
      OR source_ref->>'id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR jsonb_typeof(source_ref->'version') IS DISTINCT FROM 'number'
      OR source_ref->>'version' !~ '^[1-9][0-9]*$'
      OR jsonb_typeof(source_ref->'checksum') IS DISTINCT FROM 'string'
      OR source_ref->>'checksum' !~ '^[a-f0-9]{64}$'
    THEN
      RETURN FALSE;
    END IF;
  END LOOP;
  RETURN TRUE;
END;
$$;

-- The live Movement request and run rows use one typed, immutable scope. Keep
-- the legacy coordinator proposal scope accepted below so disposable M17
-- proofs remain replay-compatible while new admission rows fail closed.
CREATE OR REPLACE FUNCTION m17_movement_scope_valid(value JSONB, expected_kind TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  item JSONB;
  source_ref JSONB;
  target JSONB;
BEGIN
  IF expected_kind NOT IN ('assistant_guide_live', 'assistant_briefing', 'assistant_coordinator')
    OR jsonb_typeof(value) IS DISTINCT FROM 'object'
    OR jsonb_typeof(value->'kind') IS DISTINCT FROM 'string'
    OR value->>'kind' <> expected_kind
    OR jsonb_typeof(value->'goal') IS DISTINCT FROM 'string'
    OR char_length(value->>'goal') NOT BETWEEN 1 AND 2000
    OR btrim(value->>'goal') = ''
    OR jsonb_typeof(value->'questTitle') IS DISTINCT FROM 'string'
    OR char_length(value->>'questTitle') > 2000
    OR value->'questNotes' IS NULL
    OR (value->'questNotes' IS NOT NULL AND jsonb_typeof(value->'questNotes') NOT IN ('string', 'null'))
    OR jsonb_typeof(value->'items') IS DISTINCT FROM 'array'
    OR jsonb_array_length(value->'items') > 25
    OR jsonb_typeof(value->'capabilityIds') IS DISTINCT FROM 'array'
    OR jsonb_array_length(value->'capabilityIds') > 16
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(value->'capabilityIds') AS capability
      WHERE jsonb_typeof(capability) IS DISTINCT FROM 'string')
    OR jsonb_typeof(value->'guideSources') IS DISTINCT FROM 'array'
    OR jsonb_array_length(value->'guideSources') > 5
    OR jsonb_typeof(value->'movement') IS DISTINCT FROM 'object'
    OR ((value->'movement') - ARRAY['agentVersion', 'destination', 'target']::text[]) <> '{}'::jsonb
    OR jsonb_typeof(value->'movement'->'agentVersion') IS DISTINCT FROM 'number'
    OR value->'movement'->>'agentVersion' !~ '^[1-9][0-9]*$'
    OR value->'movement'->>'destination' <> 'opencode'
    OR ((value->'movement'->'target') IS NOT NULL AND jsonb_typeof(value->'movement'->'target') NOT IN ('object', 'null'))
    OR ((value->'movement'->'target') IS NOT NULL AND jsonb_typeof(value->'movement'->'target') = 'object'
      AND ((value->'movement'->'target') - ARRAY['kind', 'projectId', 'version', 'title']::text[]) <> '{}'::jsonb)
    OR (value - 'kind' - 'goal' - 'questTitle' - 'questNotes' - 'items'
      - 'capabilityIds' - 'guideSources' - 'movement' - 'revisionNote') <> '{}'::jsonb
  THEN
    RETURN FALSE;
  END IF;

  IF value ? 'revisionNote' AND (
    jsonb_typeof(value->'revisionNote') IS DISTINCT FROM 'string'
    OR char_length(value->>'revisionNote') > 2000
  ) THEN
    RETURN FALSE;
  END IF;

  FOR item IN SELECT jsonb_array_elements(value->'items') LOOP
    IF jsonb_typeof(item) IS DISTINCT FROM 'object'
      OR (item - 'id' - 'version' - 'title' - 'body') <> '{}'::jsonb
      OR jsonb_typeof(item->'id') IS DISTINCT FROM 'string'
      OR item->>'id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR jsonb_typeof(item->'version') IS DISTINCT FROM 'number'
      OR item->>'version' !~ '^[1-9][0-9]*$'
      OR jsonb_typeof(item->'title') IS DISTINCT FROM 'string'
      OR jsonb_typeof(item->'body') IS DISTINCT FROM 'string'
    THEN
      RETURN FALSE;
    END IF;
  END LOOP;

  FOR source_ref IN SELECT jsonb_array_elements(value->'guideSources') LOOP
    IF jsonb_typeof(source_ref) IS DISTINCT FROM 'object'
      OR (source_ref - 'kind' - 'id' - 'version' - 'title' - 'body' - 'checksum' - 'href') <> '{}'::jsonb
      OR jsonb_typeof(source_ref->'kind') IS DISTINCT FROM 'string'
      OR source_ref->>'kind' NOT IN ('library', 'project_checkpoint', 'project', 'quest', 'run')
      OR (expected_kind = 'assistant_coordinator' AND source_ref->>'kind' NOT IN ('library', 'project_checkpoint', 'quest'))
      OR jsonb_typeof(source_ref->'id') IS DISTINCT FROM 'string'
      OR source_ref->>'id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR jsonb_typeof(source_ref->'version') IS DISTINCT FROM 'number'
      OR source_ref->>'version' !~ '^[1-9][0-9]*$'
      OR jsonb_typeof(source_ref->'title') IS DISTINCT FROM 'string'
      OR jsonb_typeof(source_ref->'body') IS DISTINCT FROM 'string'
      OR jsonb_typeof(source_ref->'checksum') IS DISTINCT FROM 'string'
      OR source_ref->>'checksum' !~ '^[a-f0-9]{64}$'
      OR (source_ref ? 'href' AND jsonb_typeof(source_ref->'href') IS DISTINCT FROM 'string')
    THEN
      RETURN FALSE;
    END IF;
  END LOOP;

  IF jsonb_typeof(value->'movement'->'target') = 'object' THEN
    target := value->'movement'->'target';
    IF jsonb_typeof(target->'kind') IS DISTINCT FROM 'string'
      OR target->>'kind' NOT IN ('new_project', 'existing_project', 'standalone')
      OR (target->>'kind' = 'existing_project' AND (
        target->>'projectId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR target->>'version' !~ '^[1-9][0-9]*$'
      ))
    THEN
      RETURN FALSE;
    END IF;
  END IF;
  RETURN TRUE;
END;
$$;

-- Keep the existing Movement guide contract while allowing the separately
-- typed coordinator request. The destination remains Mock for both kinds.
ALTER TABLE assistant_requests
  DROP CONSTRAINT IF EXISTS assistant_requests_kind_check,
  DROP CONSTRAINT IF EXISTS assistant_requests_destination_check;

ALTER TABLE assistant_requests
  ADD CONSTRAINT assistant_requests_kind_check
    CHECK (kind IN ('guide', 'guide_live', 'briefing', 'coordinator')),
  ADD CONSTRAINT assistant_requests_destination_check
    CHECK (destination IN ('mock', 'opencode')),
  ADD CONSTRAINT assistant_requests_destination_kind_check
    CHECK (
      (kind = 'guide' AND destination = 'mock')
      OR (kind IN ('guide_live', 'briefing') AND destination = 'opencode')
      OR (kind = 'coordinator' AND destination IN ('mock', 'opencode'))
    ),
  ADD CONSTRAINT assistant_requests_movement_scope_check
    CHECK (
      kind NOT IN ('guide_live', 'briefing')
      OR (
        m17_movement_scope_valid(scope,
          CASE WHEN kind = 'guide_live' THEN 'assistant_guide_live' ELSE 'assistant_briefing' END)
        AND btrim(question) = scope->>'goal'
      )
    ),
  ADD CONSTRAINT assistant_requests_coordinator_scope_check
    CHECK (
      kind <> 'coordinator'
      OR (
        (m17_coordinator_scope_valid(scope, FALSE)
          OR m17_movement_scope_valid(scope, 'assistant_coordinator'))
        AND btrim(question) = scope->>'goal'
      )
    );

-- Bind the existing request/run pair to the same typed request kind. The
-- generated discriminator is null for quest and Library rows, so their
-- existing FK behavior remains unchanged while cross-kind links fail closed.
ALTER TABLE assistant_requests
  ADD CONSTRAINT assistant_requests_owner_id_kind_key
    UNIQUE (owner_key, id, kind);

ALTER TABLE agent_runs
  ADD COLUMN assistant_request_kind TEXT GENERATED ALWAYS AS (
    CASE
      WHEN run_kind = 'assistant_guide' THEN 'guide'
      WHEN run_kind = 'assistant_guide_live' THEN 'guide_live'
      WHEN run_kind = 'assistant_briefing' THEN 'briefing'
      WHEN run_kind = 'assistant_coordinator' THEN 'coordinator'
      ELSE NULL
    END
  ) STORED;

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_assistant_kind_fk
    FOREIGN KEY (owner_key, assistant_request_id, assistant_request_kind)
    REFERENCES assistant_requests (owner_key, id, kind)
    ON DELETE CASCADE;

ALTER TABLE agent_runs
  DROP CONSTRAINT IF EXISTS agent_runs_run_kind_check,
  DROP CONSTRAINT IF EXISTS agent_runs_kind_target_check;

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_run_kind_check
    CHECK (
      run_kind IN (
        'quest', 'library_enrichment', 'assistant_guide',
        'assistant_guide_live', 'assistant_briefing', 'assistant_coordinator'
      )
    ),
  ADD CONSTRAINT agent_runs_kind_target_check
    CHECK (
      (run_kind = 'quest'
        AND quest_id IS NOT NULL
        AND content_item_id IS NULL
        AND assistant_request_id IS NULL)
      OR (run_kind = 'library_enrichment'
        AND quest_id IS NULL
        AND content_item_id IS NOT NULL
        AND assistant_request_id IS NULL)
      OR (run_kind IN ('assistant_guide', 'assistant_guide_live', 'assistant_briefing', 'assistant_coordinator')
        AND quest_id IS NULL
        AND content_item_id IS NULL
        AND assistant_request_id IS NOT NULL)
    ),
  ADD CONSTRAINT agent_runs_coordinator_shape_check
    CHECK (
      run_kind <> 'assistant_coordinator'
      OR (
        scenario = 'draft'
        AND (
          (adapter_id = 'mock' AND (
            (status = 'queued' AND review_state IS NULL)
            OR (status = 'completed' AND review_state IN ('pending', 'accepted'))
          ))
          OR (adapter_id IN ('opencode', 'opencode-go')
            AND status IN ('queued', 'running', 'completed', 'failed', 'cancelled', 'blocked'))
        )
      )
    ),
  ADD CONSTRAINT agent_runs_coordinator_scope_check
    CHECK (
      run_kind <> 'assistant_coordinator'
      OR (
        (adapter_id = 'mock' AND m17_coordinator_scope_valid(scope, TRUE))
        OR (adapter_id IN ('opencode', 'opencode-go')
          AND m17_movement_scope_valid(scope, 'assistant_coordinator'))
      )
    ),
  ADD CONSTRAINT agent_runs_assistant_adapter_check
    CHECK (
      (run_kind = 'assistant_guide' AND adapter_id = 'mock')
      OR (run_kind IN ('assistant_guide_live', 'assistant_briefing') AND adapter_id IN ('opencode', 'opencode-go'))
      OR (run_kind = 'assistant_coordinator' AND adapter_id IN ('mock', 'opencode', 'opencode-go'))
      OR run_kind NOT IN ('assistant_guide', 'assistant_guide_live', 'assistant_briefing')
    );

-- Keep the coordinator open-run rule separate from the legacy Guide index.
CREATE UNIQUE INDEX agent_runs_open_coordinator_idx
  ON agent_runs (assistant_request_id)
  WHERE run_kind = 'assistant_coordinator'
    AND assistant_request_id IS NOT NULL
    AND (
      status IN ('queued', 'running', 'awaiting_approval')
      OR (status = 'completed' AND review_state = 'pending')
      OR cleanup_pending
    );

CREATE UNIQUE INDEX agent_runs_open_live_assistant_idx
  ON agent_runs (assistant_request_id)
  WHERE run_kind IN ('assistant_guide_live', 'assistant_briefing')
    AND assistant_request_id IS NOT NULL
    AND (
      status IN ('queued', 'running', 'awaiting_approval')
      OR (status = 'completed' AND review_state = 'pending')
      OR cleanup_pending
    );

-- Existing artifact rows are left untouched. The application-level
-- coordinator admission/replay proof remains authoritative for canonical body
-- and checksum binding because a table-wide checksum check would change the
-- older guide/test artifact contract.

-- A coordinator cannot be marked accepted by a direct row writer. The
-- acceptance helper inserts the immutable event first; this trigger verifies
-- that it is a post-review event for the current pending version, and the run
-- trigger below verifies that the versioned state transition has that event.
CREATE OR REPLACE FUNCTION m17_guard_coordinator_acceptance_event()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  current_run RECORD;
BEGIN
  IF NEW.type <> 'accepted' THEN
    RETURN NEW;
  END IF;
  SELECT run_kind,status,review_state,version
    INTO current_run
    FROM agent_runs
   WHERE id=NEW.run_id AND owner_key='local'
   FOR UPDATE;
  IF NOT FOUND OR current_run.run_kind <> 'assistant_coordinator' THEN
    RETURN NEW;
  END IF;
  IF current_run.status <> 'completed' OR current_run.review_state <> 'pending' THEN
    RAISE EXCEPTION 'coordinator acceptance requires a pending completed review'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.request_id IS NULL
     OR COALESCE(NEW.payload->>'action','') <> 'accept'
     OR COALESCE(NEW.payload->>'approvalRequestId','') <> NEW.request_id::text
     OR COALESCE(NEW.payload->>'expectedRunVersion','') !~ '^[1-9][0-9]*$'
     OR (
          CASE
          WHEN COALESCE(NEW.payload->>'expectedRunVersion','') ~ '^[1-9][0-9]*$'
            THEN (NEW.payload->>'expectedRunVersion')::integer IS DISTINCT FROM current_run.version
          ELSE TRUE
          END
        )
     OR COALESCE(NEW.payload->>'acceptedRunVersion','') !~ '^[1-9][0-9]*$'
     OR (
          CASE
          WHEN COALESCE(NEW.payload->>'acceptedRunVersion','') ~ '^[1-9][0-9]*$'
            THEN (NEW.payload->>'acceptedRunVersion')::integer IS DISTINCT FROM current_run.version + 1
          ELSE TRUE
          END
        )
  THEN
    RAISE EXCEPTION 'coordinator acceptance event does not match the pending run version'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER m17_coordinator_acceptance_event_guard
BEFORE INSERT ON run_events
FOR EACH ROW EXECUTE FUNCTION m17_guard_coordinator_acceptance_event();

CREATE OR REPLACE FUNCTION m17_guard_coordinator_accepted_run()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.run_kind = 'assistant_coordinator'
     AND NEW.status = 'completed'
     AND NEW.review_state = 'accepted'
     AND NOT EXISTS (
       SELECT 1
       FROM run_events e
       WHERE e.run_id=NEW.id
         AND e.type='accepted'
         AND e.request_id IS NOT NULL
         AND e.payload->>'acceptedRunVersion' = NEW.version::text
     )
  THEN
    RAISE EXCEPTION 'coordinator accepted run requires an immutable acceptance event'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER m17_coordinator_accepted_run_guard
BEFORE INSERT OR UPDATE OF status,review_state,version ON agent_runs
FOR EACH ROW EXECUTE FUNCTION m17_guard_coordinator_accepted_run();
