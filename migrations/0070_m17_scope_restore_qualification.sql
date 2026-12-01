-- Repair the M17 scope predicate for logical restores that execute table data
-- with an empty search_path. Keep the existing function OID so assistant_requests
-- CHECK constraints remain attached to the same predicate.
DO $$
DECLARE
  definition TEXT;
  needle CONSTANT TEXT := 'RETURN m17_movement_scope_valid_legacy(';
  qualified_needle CONSTANT TEXT := 'RETURN public.m17_movement_scope_valid_legacy(';
  qualified_definition TEXT;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'm17_movement_scope_valid_legacy'
      AND pg_get_function_identity_arguments(p.oid) = 'value jsonb, expected_kind text'
  ) THEN
    RAISE EXCEPTION 'M17 legacy scope predicate is unavailable';
  END IF;

  SELECT pg_get_functiondef(p.oid)
    INTO definition
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'm17_movement_scope_valid'
    AND pg_get_function_identity_arguments(p.oid) = 'value jsonb, expected_kind text';

  IF definition IS NULL THEN
    RAISE EXCEPTION 'M17 scope predicate is unavailable';
  END IF;
  IF definition NOT LIKE '%peopleContext%'
    OR definition NOT LIKE '%workflowPrompt%'
    OR definition NOT LIKE '%dateRange%'
    OR definition NOT LIKE '%normalized%' THEN
    RAISE EXCEPTION 'M17 scope predicate definition is not the reviewed compatibility function';
  END IF;
  IF length(definition) - length(replace(definition, needle, '')) = 0
    AND length(definition) - length(replace(definition, qualified_needle, '')) = length(qualified_needle) THEN
    RETURN;
  END IF;
  IF length(definition) - length(replace(definition, needle, '')) <> length(needle)
    OR length(definition) - length(replace(definition, qualified_needle, '')) <> 0 THEN
    RAISE EXCEPTION 'M17 scope predicate legacy call is not uniquely recognizable';
  END IF;

  qualified_definition := replace(
    definition,
    needle,
    'RETURN public.m17_movement_scope_valid_legacy('
  );
  IF qualified_definition = definition THEN
    RAISE EXCEPTION 'M17 scope predicate legacy call was not qualified';
  END IF;
  EXECUTE qualified_definition;
END;
$$;
