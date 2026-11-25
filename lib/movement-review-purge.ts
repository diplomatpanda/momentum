import type postgres from "postgres";

export const MOVEMENT_REVIEW_RETENTION_MS = 30 * 86_400_000;

export async function lockMovementReview(tx: postgres.Sql) {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('momentum:movement-review',0)),
    set_config('momentum.review_write','on',true)`;
}

/** Worker-safe purge primitive with fail-closed dependency checks. */
export async function purgeMovementReviewInTransaction(
  tx: postgres.Sql,
  now = new Date(),
) {
  await lockMovementReview(tx);
  const cutoff = new Date(
    now.getTime() - MOVEMENT_REVIEW_RETENTION_MS,
  ).toISOString();
  const rows = await tx`
    SELECT r.id,r.content_item_id,r.source_id,r.source_checksum,
      r.source_version,r.occurrence_key
    FROM movement_review_items r
    JOIN content_items c ON c.id=r.content_item_id AND c.owner_key=r.owner_key
    WHERE r.owner_key='local' AND r.state='deleted' AND r.archived_at <= ${cutoff}
      AND c.kind='Review' AND c.status='archived'
      AND NOT EXISTS (
        SELECT 1 FROM movement_review_assistant_turns t
        JOIN agent_runs active ON active.id=t.run_id AND active.owner_key=t.owner_key
        WHERE t.owner_key=r.owner_key AND t.review_item_id=r.id
          AND (active.status IN ('queued','running','awaiting_approval') OR active.cleanup_pending)
      )
    ORDER BY r.archived_at,r.id
    LIMIT 100 FOR UPDATE OF r,c SKIP LOCKED`;
  let purged = 0;
  for (const row of rows) {
    const assistantRuns = await tx`
      SELECT 1
      FROM movement_review_assistant_turns t
      JOIN agent_runs r ON r.id=t.run_id AND r.owner_key=t.owner_key
      WHERE t.owner_key='local' AND t.review_item_id=${row.id}
        AND (r.status IN ('queued','running','awaiting_approval','waiting_for_approval')
          OR r.cleanup_pending=true)
      LIMIT 1`;
    if (assistantRuns[0]) continue;
    const links = await tx`
      SELECT 1 FROM project_library_items WHERE item_id=${row.content_item_id}
      UNION ALL SELECT 1 FROM quest_library_items WHERE item_id=${row.content_item_id}
      UNION ALL SELECT 1 FROM quests WHERE source_item_id=${row.content_item_id}
      UNION ALL SELECT 1 FROM note_relations
        WHERE source_item_id=${row.content_item_id} OR target_item_id=${row.content_item_id}
      UNION ALL SELECT 1 FROM person_aliases WHERE source_item_id=${row.content_item_id}
      UNION ALL SELECT 1 FROM person_field_sources WHERE source_item_id=${row.content_item_id}
      UNION ALL SELECT 1 FROM person_interactions WHERE source_item_id=${row.content_item_id}
      UNION ALL SELECT 1 FROM person_interaction_versions WHERE source_item_id=${row.content_item_id}
      UNION ALL SELECT 1 FROM person_interaction_sources WHERE source_item_id=${row.content_item_id}
      UNION ALL SELECT 1 FROM person_relationships WHERE library_item_id=${row.content_item_id}
      UNION ALL SELECT 1 FROM content_item_attachments WHERE content_item_id=${row.content_item_id}
      LIMIT 1`;
    if (links[0]) continue;
    const turns = await tx`
      SELECT assistant_request_id,run_id
      FROM movement_review_assistant_turns
      WHERE owner_key='local' AND review_item_id=${row.id}
      FOR UPDATE`;
    await tx`DELETE FROM movement_review_assistant_turns
      WHERE owner_key='local' AND review_item_id=${row.id}`;
    for (const turn of turns) {
      await tx`DELETE FROM assistant_requests ar
        WHERE ar.owner_key='local' AND ar.id=${turn.assistant_request_id}
          AND NOT EXISTS (SELECT 1 FROM movement_review_assistant_turns t WHERE t.assistant_request_id=ar.id)
          AND NOT EXISTS (SELECT 1 FROM agent_runs other WHERE other.assistant_request_id=ar.id AND other.id<>${turn.run_id})`;
      await tx`DELETE FROM agent_runs r
        WHERE r.owner_key='local' AND r.id=${turn.run_id}
          AND r.assistant_request_id=${turn.assistant_request_id}
          AND r.quest_id IS NULL AND r.content_item_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM movement_review_assistant_turns t WHERE t.run_id=r.id)`;
    }
    await tx`DELETE FROM movement_review_conversions
      WHERE owner_key='local' AND review_item_id=${row.id}`;
    await tx`DELETE FROM review_collection_members
      WHERE owner_key='local' AND item_id=${row.content_item_id}`;
    await tx`INSERT INTO movement_review_tombstones
      (owner_key,source_id,source_checksum,source_version,occurrence_key,original_item_id)
      VALUES ('local',${row.source_id},${row.source_checksum},${row.source_version},${row.occurrence_key},${row.id})
      ON CONFLICT DO NOTHING`;
    await tx`DELETE FROM movement_review_items
      WHERE owner_key='local' AND id=${row.id}`;
    await tx`DELETE FROM content_items
      WHERE owner_key='local' AND id=${row.content_item_id}
        AND kind='Review' AND status='archived'`;
    purged++;
  }
  return { purged };
}
