-- Optional owner-reviewed product workflow prompts. These are preview-only
-- until a workflow explicitly opts into an approved agent run.
INSERT INTO agent_prompts (id, owner_key, prompt_key, body, version)
VALUES
  (gen_random_uuid(), 'local', 'weekly-closeout', 'Review this week''s approved work context and suggest a concise owner-reviewed closeout. Do not apply changes.\n\nWeek: {{week_start}}\n\n{{context}}', 1),
  (gen_random_uuid(), 'local', 'project-handoff', 'Prepare a concise, owner-reviewed handoff for {{project_name}} from the approved context. Do not apply changes.\n\n{{context}}', 1),
  (gen_random_uuid(), 'local', 'source-impact', 'Summarize the likely impact of the changed source {{source_title}} on linked work using only approved context. Do not apply changes.\n\n{{context}}', 1),
  (gen_random_uuid(), 'local', 'work-session', 'Help the owner plan a focused {{session_minutes}} minute session from the approved context. Do not apply changes.\n\n{{context}}', 1),
  (gen_random_uuid(), 'local', 'task-preview', 'Preview a bounded draft task for {{task_title}} with goal {{goal}} using only approved context. Do not queue or apply work.\n\n{{context}}', 1)
ON CONFLICT (owner_key, prompt_key, companion_id) DO NOTHING;

INSERT INTO agent_prompt_history (id, owner_key, prompt_key, version, body, action)
SELECT gen_random_uuid(), owner_key, prompt_key, version, body, 'save'
FROM agent_prompts p
WHERE companion_id IS NULL
  AND prompt_key IN ('weekly-closeout', 'project-handoff', 'source-impact', 'work-session', 'task-preview')
  AND NOT EXISTS (
    SELECT 1 FROM agent_prompt_history h
    WHERE h.owner_key=p.owner_key AND h.prompt_key=p.prompt_key
      AND h.companion_id IS NULL AND h.version=p.version
  );
