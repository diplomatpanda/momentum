import type postgres from "postgres";

export const LIBRARY_ARCHIVE_RETENTION_MS = 30 * 86_400_000;
export const LIBRARY_ARCHIVE_PURGE_BATCH_SIZE = 100;

export type ArchiveRetentionResult = {
  selected: number;
  eligible: number;
  protected: number;
  purged: number;
  dryRun: boolean;
  cutoff: string;
};

export type ArchiveRetentionOptions = {
  now?: Date;
  dryRun?: boolean;
  batchSize?: number;
};

/**
 * The identifier is an internal SQL expression, never user input. Broad JSON
 * checks preserve import, workflow, and agent history whose schema stores
 * canonical IDs as evidence instead of foreign keys.
 */
function protectedPredicate(id: "c.id" | "$1") {
  const text = id === "c.id" ? "c.id::text" : "$1::text";
  return `
    EXISTS (SELECT 1 FROM project_library_items WHERE item_id = ${id})
    OR EXISTS (SELECT 1 FROM quest_library_items WHERE item_id = ${id})
    OR EXISTS (SELECT 1 FROM quests WHERE source_item_id = ${id})
    OR EXISTS (SELECT 1 FROM note_relations WHERE source_item_id = ${id} OR target_item_id = ${id})
    OR EXISTS (SELECT 1 FROM note_relation_resolutions WHERE source_item_id = ${id} OR prior_target_item_id = ${id})
    OR EXISTS (SELECT 1 FROM note_features WHERE content_item_id = ${id})
    OR EXISTS (SELECT 1 FROM note_review_outcomes WHERE review_item_id = ${id})
    OR EXISTS (SELECT 1 FROM weekly_quest_memberships WHERE review_item_id = ${id})
    OR EXISTS (SELECT 1 FROM scratch_conversions WHERE source_item_id = ${id})
    OR EXISTS (SELECT 1 FROM person_aliases WHERE source_item_id = ${id})
    OR EXISTS (SELECT 1 FROM person_field_sources WHERE source_item_id = ${id})
    OR EXISTS (SELECT 1 FROM person_interactions WHERE source_item_id = ${id})
    OR EXISTS (SELECT 1 FROM person_interaction_versions WHERE source_item_id = ${id})
    OR EXISTS (SELECT 1 FROM person_interaction_sources WHERE source_item_id = ${id})
    OR EXISTS (SELECT 1 FROM person_relationships WHERE library_item_id = ${id})
    OR EXISTS (SELECT 1 FROM native_source_provenance WHERE content_item_id = ${id})
    OR EXISTS (SELECT 1 FROM movement_review_items WHERE content_item_id = ${id} OR canonical_source_item_id = ${id})
    OR EXISTS (SELECT 1 FROM movement_review_sources WHERE native_source_item_id = ${id})
    OR EXISTS (SELECT 1 FROM movement_review_conversions WHERE source_content_item_id = ${id})
    OR EXISTS (SELECT 1 FROM review_collection_members WHERE item_id = ${id})
    OR EXISTS (SELECT 1 FROM content_item_attachments WHERE content_item_id = ${id})
    OR EXISTS (SELECT 1 FROM content_item_gallery_occurrences WHERE content_item_id = ${id})
    OR EXISTS (SELECT 1 FROM attachment_upload_sessions WHERE content_item_id = ${id})
    OR EXISTS (SELECT 1 FROM library_suggestions WHERE content_item_id = ${id})
    OR EXISTS (SELECT 1 FROM discover_relevance_decisions WHERE source_item_id = ${id})
    OR EXISTS (SELECT 1 FROM library_discover_decisions WHERE item_id = ${id})
    OR EXISTS (SELECT 1 FROM agent_runs WHERE content_item_id = ${id} OR scope::text LIKE '%' || ${text} || '%')
    OR EXISTS (SELECT 1 FROM run_events WHERE payload::text LIKE '%' || ${text} || '%')
    OR EXISTS (SELECT 1 FROM run_artifacts WHERE body LIKE '%' || ${text} || '%')
    OR EXISTS (SELECT 1 FROM assistant_requests WHERE scope::text LIKE '%' || ${text} || '%')
    OR EXISTS (SELECT 1 FROM workstation_requests WHERE payload::text LIKE '%' || ${text} || '%' OR coalesce(result::text, '') LIKE '%' || ${text} || '%')
    OR EXISTS (SELECT 1 FROM workstation_events WHERE payload::text LIKE '%' || ${text} || '%')
    OR EXISTS (SELECT 1 FROM project_events WHERE payload::text LIKE '%' || ${text} || '%')
    OR EXISTS (SELECT 1 FROM product_workflows WHERE payload::text LIKE '%' || ${text} || '%')
    OR EXISTS (SELECT 1 FROM product_activity_events WHERE metadata::text LIKE '%' || ${text} || '%')
    OR EXISTS (SELECT 1 FROM review_collection_action_receipts WHERE result::text LIKE '%' || ${text} || '%')
    OR EXISTS (SELECT 1 FROM movement_review_action_receipts WHERE result::text LIKE '%' || ${text} || '%')
    OR EXISTS (
      SELECT 1 FROM offline_sync_bootstrap_records b
      JOIN offline_sync_bootstraps s ON s.id = b.bootstrap_id
      WHERE b.entity_id = ${text} AND b.kind = 'library' AND s.expires_at > now()
    )
    OR EXISTS (SELECT 1 FROM import_ledger_entries WHERE destination_id = ${id} OR provenance::text LIKE '%' || ${text} || '%' OR before_snapshot::text LIKE '%' || ${text} || '%' OR after_snapshot::text LIKE '%' || ${text} || '%')
    OR EXISTS (SELECT 1 FROM hq_migration_entries WHERE destination_id = ${id} OR mapping::text LIKE '%' || ${text} || '%' OR before_snapshot::text LIKE '%' || ${text} || '%' OR after_snapshot::text LIKE '%' || ${text} || '%')
    OR EXISTS (SELECT 1 FROM hq_graph_migration_entries WHERE destination_id = ${id} OR mapping::text LIKE '%' || ${text} || '%' OR before_snapshot::text LIKE '%' || ${text} || '%' OR after_snapshot::text LIKE '%' || ${text} || '%')
    OR EXISTS (SELECT 1 FROM hq_migration_effects WHERE effect_key::text LIKE '%' || ${text} || '%' OR before_snapshot::text LIKE '%' || ${text} || '%' OR after_snapshot::text LIKE '%' || ${text} || '%')
  `;
}

/**
 * Permanently removes only unlinked, old Library rows. Every known canonical
 * reference is checked before deletion. The offline-sync trigger records the
 * delete for devices that still have the row cached.
 */
export async function purgeArchivedLibraryInTransaction(
  tx: postgres.Sql,
  options: ArchiveRetentionOptions = {},
): Promise<ArchiveRetentionResult> {
  const now = options.now ?? new Date();
  // "Older than 30 days" is strict. A row exactly on the cutoff remains
  // reversible until the next daily run.
  const cutoff = new Date(
    now.getTime() - LIBRARY_ARCHIVE_RETENTION_MS,
  ).toISOString();
  const dryRun = options.dryRun ?? false;
  const batchSize = Math.min(
    Math.max(options.batchSize ?? LIBRARY_ARCHIVE_PURGE_BATCH_SIZE, 1),
    LIBRARY_ARCHIVE_PURGE_BATCH_SIZE,
  );

  if (dryRun) {
    // Preview scans the full backlog without locks or mutation.
    const [summary] = await tx.unsafe(
      `SELECT count(*)::int AS selected,
          count(*) FILTER (WHERE NOT (${protectedPredicate("c.id")}))::int AS eligible,
          count(*) FILTER (WHERE ${protectedPredicate("c.id")})::int AS protected
       FROM content_items c
       WHERE c.owner_key='local' AND c.status='archived'
         AND c.archived_at IS NOT NULL AND c.archived_at < $1`,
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

  await tx`SELECT pg_advisory_xact_lock(hashtextextended('momentum:library-archive-retention', 0))`;

  // Filter protected rows before LIMIT so an old protected row cannot starve
  // newer eligible rows from a bounded daily batch.
  const rows = await tx.unsafe(
    `SELECT c.id
     FROM content_items c
     WHERE c.owner_key='local' AND c.status='archived'
       AND c.archived_at IS NOT NULL AND c.archived_at < $1
       AND NOT (${protectedPredicate("c.id")})
     ORDER BY c.archived_at, c.id
     LIMIT $2
     FOR UPDATE OF c SKIP LOCKED`,
    [cutoff, batchSize],
  );

  let purged = 0;
  let protectedCount = 0;
  for (const row of rows) {
    // This check runs under a fresh READ COMMITTED snapshot after locking.
    const [current] = await tx.unsafe(
      `SELECT c.id
       FROM content_items c
       WHERE c.owner_key='local' AND c.id=$1
         AND c.status='archived' AND c.archived_at < $2
         AND (${protectedPredicate("$1")})
       LIMIT 1`,
      [row.id, cutoff],
    );
    if (current) {
      protectedCount++;
      continue;
    }
    const [deleted] = await tx.unsafe(
      `DELETE FROM content_items
       WHERE owner_key='local' AND id=$1
         AND status='archived' AND archived_at < $2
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
