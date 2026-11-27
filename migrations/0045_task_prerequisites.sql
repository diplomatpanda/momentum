-- Task prerequisites are owner-scoped graph edges. The project column remains
-- useful audit metadata for the dependent task, but standalone and
-- cross-project tasks must be allowed to participate in the graph.
ALTER TABLE quest_prerequisites
  ALTER COLUMN project_id DROP NOT NULL;

CREATE INDEX IF NOT EXISTS quest_prerequisites_owner_graph_idx
  ON quest_prerequisites (owner_key, quest_id, prerequisite_quest_id)
  WHERE removed_at IS NULL;
