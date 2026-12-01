-- Extend the 0033 live Movement scope predicate without changing historical
-- SQL or the function OID referenced by its CHECK constraints. The helper is
-- a private copy of the original predicate; the public function is replaced
-- in place and delegates to it after validating/removing additive fields.

CREATE FUNCTION m17_movement_scope_valid_legacy(value JSONB, expected_kind TEXT)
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

CREATE OR REPLACE FUNCTION m17_movement_scope_valid(value JSONB, expected_kind TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  normalized JSONB := value;
BEGIN
  IF value ? 'peopleContext' AND jsonb_typeof(value->'peopleContext') IS DISTINCT FROM 'object' THEN
    RETURN FALSE;
  END IF;
  IF value ? 'workflowPrompt' AND (
    jsonb_typeof(value->'workflowPrompt') IS DISTINCT FROM 'object'
    OR ((value->'workflowPrompt') - ARRAY['key', 'body', 'version', 'updatedAt', 'source', 'companionId']::text[]) <> '{}'::jsonb
    OR jsonb_typeof(value->'workflowPrompt'->'key') IS DISTINCT FROM 'string'
    OR char_length(value->'workflowPrompt'->>'key') NOT BETWEEN 1 AND 200
    OR jsonb_typeof(value->'workflowPrompt'->'body') IS DISTINCT FROM 'string'
    OR char_length(value->'workflowPrompt'->>'body') NOT BETWEEN 1 AND 20000
    OR jsonb_typeof(value->'workflowPrompt'->'version') IS DISTINCT FROM 'number'
    OR value->'workflowPrompt'->>'version' !~ '^[1-9][0-9]*$'
    OR (value->'workflowPrompt' ? 'updatedAt' AND value->'workflowPrompt'->'updatedAt' IS NOT NULL
      AND (jsonb_typeof(value->'workflowPrompt'->'updatedAt') NOT IN ('string', 'null')
        OR (jsonb_typeof(value->'workflowPrompt'->'updatedAt') = 'string'
          AND char_length(value->'workflowPrompt'->>'updatedAt') > 100)))
    OR jsonb_typeof(value->'workflowPrompt'->'source') IS DISTINCT FROM 'string'
    OR value->'workflowPrompt'->>'source' NOT IN ('owner', 'companion')
    OR (value->'workflowPrompt' ? 'companionId' AND value->'workflowPrompt'->'companionId' IS NOT NULL
      AND (jsonb_typeof(value->'workflowPrompt'->'companionId') NOT IN ('string', 'null')
        OR (jsonb_typeof(value->'workflowPrompt'->'companionId') = 'string'
          AND value->'workflowPrompt'->>'companionId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')))
  ) THEN
    RETURN FALSE;
  END IF;
  IF value ? 'outputDetail' AND (
    jsonb_typeof(value->'outputDetail') IS DISTINCT FROM 'string'
    OR value->>'outputDetail' NOT IN ('brief', 'detailed')
  ) THEN
    RETURN FALSE;
  END IF;
  IF value ? 'dateRange' AND (
    jsonb_typeof(value->'dateRange') IS DISTINCT FROM 'object'
    OR ((value->'dateRange') - ARRAY['from', 'to']::text[]) <> '{}'::jsonb
    OR (value->'dateRange' ? 'from' AND value->'dateRange'->'from' IS NOT NULL
      AND (jsonb_typeof(value->'dateRange'->'from') IS DISTINCT FROM 'string'
        OR value->'dateRange'->>'from' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'))
    OR (value->'dateRange' ? 'to' AND value->'dateRange'->'to' IS NOT NULL
      AND (jsonb_typeof(value->'dateRange'->'to') IS DISTINCT FROM 'string'
        OR value->'dateRange'->>'to' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'))
  ) THEN
    RETURN FALSE;
  END IF;
  IF jsonb_typeof(value->'guideSources') = 'array' THEN
    SELECT COALESCE(jsonb_agg(entry - 'updatedAt'), '[]'::jsonb)
      INTO normalized
      FROM jsonb_array_elements(value->'guideSources') AS entry;
    normalized := jsonb_set(value, '{guideSources}', normalized);
  END IF;
  normalized := normalized - 'peopleContext' - 'workflowPrompt' - 'outputDetail' - 'dateRange';
  RETURN public.m17_movement_scope_valid_legacy(normalized, expected_kind);
END;
$$;
