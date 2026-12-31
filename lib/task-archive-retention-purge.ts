import type postgres from "postgres";

export const TASK_ARCHIVE_RETENTION_MS = 30 * 86_400_000;
export const TASK_ARCHIVE_PURGE_BATCH_SIZE = 100;

export type TaskArchiveRetentionResult = {
  selected: number;
  eligible: number;
  protected: number;
  purged: number;
  dryRun: boolean;
  cutoff: string;
};

export type TaskArchiveRetentionOptions = {
  now?: Date;
  dryRun?: boolean;
  batchSize?: number;
};

/**
 * Tasks keep their canonical source, prerequisite, run, recurrence, People,
 * resume, and historical Weekly references. Receipts and workflow history that
 * name a task also protect it from deletion. The identifier is an internal SQL
 * expression, never user input.
 */
function protectedPredicate(id: "q.id" | "$1") {
  const value = id === "q.id" ? "q.id" : "$1";
  const text = id === "q.id" ? "q.id::text" : "$1::text";
  return `
    EXISTS (
      SELECT 1 FROM quests source
      WHERE source.id = ${value} AND source.source_item_id IS NOT NULL
    )
    OR EXISTS (
      SELECT 1 FROM quests recurrence
      WHERE recurrence.id = ${value} AND recurrence.recurrence_id IS NOT NULL
    )
    OR EXISTS (SELECT 1 FROM quest_library_items WHERE quest_id = ${value})
    OR EXISTS (SELECT 1 FROM agent_runs WHERE quest_id = ${value})
    OR EXISTS (
      SELECT 1 FROM quest_prerequisites
      WHERE quest_id = ${value} OR prerequisite_quest_id = ${value}
    )
    OR EXISTS (SELECT 1 FROM weekly_quest_memberships WHERE quest_id = ${value})
    OR EXISTS (SELECT 1 FROM person_relationships WHERE quest_id = ${value})
    OR EXISTS (SELECT 1 FROM projects WHERE resume_quest_id = ${value})
    OR EXISTS (SELECT 1 FROM recurrence_occurrences WHERE instance_quest_id = ${value})
    OR EXISTS (SELECT 1 FROM quests child WHERE child.parent_quest_id = ${value})
    OR EXISTS (SELECT 1 FROM quest_groups WHERE legacy_root_task_id = ${value})
    OR EXISTS (
      SELECT 1 FROM template_apply_receipts
      WHERE ${value} = ANY(quest_ids)
    )
    OR EXISTS (
      SELECT 1 FROM movement_review_conversions WHERE target_id = ${value}
    )
    OR EXISTS (SELECT 1 FROM import_ledger_entries WHERE destination_id = ${value})
    OR EXISTS (SELECT 1 FROM hq_migration_entries WHERE destination_id = ${value})
    OR EXISTS (
      SELECT 1 FROM hq_graph_migration_entries WHERE destination_id = ${value}
    )
    OR EXISTS (
      SELECT 1 FROM coordinator_apply_results
      WHERE result::text LIKE '%' || ${text} || '%'
    )
    OR EXISTS (
      SELECT 1 FROM project_events
      WHERE payload::text LIKE '%' || ${text} || '%'
    )
    OR EXISTS (
      SELECT 1 FROM product_workflows
      WHERE payload::text LIKE '%' || ${text} || '%'
    )
    OR EXISTS (
      SELECT 1 FROM product_activity_events
      WHERE subject_id = ${value} OR metadata::text LIKE '%' || ${text} || '%'
    )
    OR EXISTS (
      SELECT 1 FROM assistant_requests
      WHERE scope::text LIKE '%' || ${text} || '%'
    )
    OR EXISTS (
      SELECT 1 FROM offline_sync_bootstrap_records b
      JOIN offline_sync_bootstraps s ON s.id = b.bootstrap_id
      WHERE b.entity_id = ${text} AND b.kind = 'quest' AND s.expires_at > now()
    )
  `;
}

/**
 * Permanently removes only unlinked, old archived tasks. Every known canonical
 * reference is checked before deletion. Owned quest events and other cascade
 * rows are removed with the task, and the offline-sync trigger records the
 * delete for devices that still have the task cached.
 */
export async function purgeArchivedTasksInTransaction(
  tx: postgres.Sql,
  options: TaskArchiveRetentionOptions = {},
): Promise<TaskArchiveRetentionResult> {
  const now = options.now ?? new Date();
  // "Older than 30 days" is strict. A task exactly on the cutoff remains
  // reversible until the next daily run.
  const cutoff = new Date(
    now.getTime() - TASK_ARCHIVE_RETENTION_MS,
  ).toISOString();
  const dryRun = options.dryRun ?? false;
  const batchSize = Math.min(
    Math.max(options.batchSize ?? TASK_ARCHIVE_PURGE_BATCH_SIZE, 1),
    TASK_ARCHIVE_PURGE_BATCH_SIZE,
  );

  if (dryRun) {
    // Preview scans the full backlog without locks or mutation.
    const [summary] = await tx.unsafe(
      `SELECT count(*)::int AS selected,
          count(*) FILTER (WHERE NOT (${protectedPredicate("q.id")}))::int AS eligible,
          count(*) FILTER (WHERE ${protectedPredicate("q.id")})::int AS protected
       FROM quests q
       WHERE q.owner_key='local' AND q.archived_at IS NOT NULL
         AND q.archived_at < $1`,
      [cutoff],
    );
    return {
      selected: Number(summary?.selected ?? 0),
      eligible: Number(summary?.eligible ?? 0),
      protected: Number(summary?.protected ?? 0),
      purged: 0,
      dryRun: true,
      cutoff,
    };
  }

  await tx`SELECT pg_advisory_xact_lock(hashtextextended('momentum:task-archive-retention', 0))`;

  // Filter protected rows before LIMIT so an old protected row cannot starve
  // newer eligible rows from a bounded daily batch.
  const rows = await tx.unsafe(
    `SELECT q.id
     FROM quests q
     WHERE q.owner_key='local' AND q.archived_at IS NOT NULL
       AND q.archived_at < $1
       AND NOT (${protectedPredicate("q.id")})
     ORDER BY q.archived_at, q.id
     LIMIT $2
     FOR UPDATE OF q SKIP LOCKED`,
    [cutoff, batchSize],
  );

  let purged = 0;
  let protectedCount = 0;
  for (const row of rows) {
    // This check runs under a fresh READ COMMITTED snapshot after locking.
    const [current] = await tx.unsafe(
      `SELECT q.id
       FROM quests q
       WHERE q.owner_key='local' AND q.id=$1
         AND q.archived_at IS NOT NULL AND q.archived_at < $2
         AND (${protectedPredicate("$1")})
       LIMIT 1`,
      [row.id, cutoff],
    );
    if (current) {
      protectedCount++;
      continue;
    }
    const [deleted] = await tx.unsafe(
      `DELETE FROM quests
       WHERE owner_key='local' AND id=$1
         AND archived_at IS NOT NULL AND archived_at < $2
       RETURNING id`,
      [row.id, cutoff],
    );
    if (deleted) purged++;
  }

  return {
    selected: rows.length,
    eligible: rows.length - protectedCount,
    protected: protectedCount,
    purged,
    dryRun: false,
    cutoff,
  };
}
