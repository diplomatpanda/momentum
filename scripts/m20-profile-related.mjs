import {
  normalizeRecoverySelection,
  readRecoveryGraph,
} from "./m20-selection-contract.mjs";

function ids(records, table) {
  return records.filter((row) => row.type === table).map(({ data }) => data.id);
}

async function associatedIds(tx, records) {
  const projectIds = ids(records, "projects");
  const questIds = ids(records, "quests");
  const itemIds = ids(records, "content_items");
  const allIds = [
    ...projectIds,
    ...questIds,
    ...itemIds,
    ...ids(records, "note_relations"),
    ...ids(records, "content_item_attachments"),
  ];
  if (!allIds.length) return {};
  const requests = await tx`
    SELECT ar.id FROM assistant_requests ar
    WHERE ar.owner_key='local' AND (
      ar.scope #>> '{movement,target,projectId}'=ANY(${projectIds}::text[])
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(
          (CASE WHEN jsonb_typeof(ar.scope->'guideSources')='array'
            THEN ar.scope->'guideSources' ELSE '[]'::jsonb END
          || CASE WHEN jsonb_typeof(ar.scope->'sourceRefs')='array'
            THEN ar.scope->'sourceRefs' ELSE '[]'::jsonb END)
        ) AS source WHERE source->>'id'=ANY(${allIds}::text[])
      )
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(ar.scope->'items')='array'
            THEN ar.scope->'items' ELSE '[]'::jsonb END
        ) AS source WHERE source->>'id'=ANY(${itemIds}::text[])
      )
      OR EXISTS (
        SELECT 1 FROM agent_runs r JOIN coordinator_apply_results cr ON cr.run_id=r.id
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(cr.result->'items')='array'
            THEN cr.result->'items' ELSE '[]'::jsonb END
        ) entry
        WHERE r.assistant_request_id=ar.id AND r.owner_key='local'
          AND cr.owner_key='local' AND entry->>'targetId'=ANY(${allIds}::text[])
      )
    ) LIMIT 101
  `;
  const receipts = await tx`
    SELECT request_id AS id FROM template_apply_receipts
    WHERE owner_key='local' AND (
      project_id=ANY(${projectIds}::uuid[])
      OR target_project_id=ANY(${projectIds}::uuid[])
      OR quest_ids && ${questIds}::uuid[]
    ) LIMIT 101
  `;
  const batches = await tx`
    SELECT DISTINCT b.id FROM import_batches b
    JOIN import_ledger_entries e ON e.batch_id=b.id
    WHERE b.owner_key='local' AND e.destination_id=ANY(${allIds}::uuid[])
    LIMIT 101
  `;
  const portfolio = await tx`
    SELECT pr.request_id AS id FROM portfolio_batch_receipts pr
    WHERE pr.owner_key='local' AND (
      EXISTS (
        SELECT 1 FROM quest_events evt
        WHERE evt.owner_key=pr.owner_key AND evt.request_id=pr.request_id
          AND evt.quest_id=ANY(${questIds}::uuid[])
      )
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(pr.result_json->'applied')='array'
            THEN pr.result_json->'applied' ELSE '[]'::jsonb END
        ) entry WHERE entry->>'id'=ANY(${allIds}::text[])
      )
    ) LIMIT 101
  `;
  return {
    movementRequestIds: requests.map(({ id }) => id),
    templateReceiptIds: receipts.map(({ id }) => id),
    acceptedBatchIds: batches.map(({ id }) => id),
    portfolioReceiptIds: portfolio.map(({ id }) => id),
  };
}

export async function readRelatedRecoveryGraph(tx, registry, initialSelection) {
  let selection = normalizeRecoverySelection(initialSelection);
  for (;;) {
    const records = await readRecoveryGraph(tx, registry, selection);
    const runIds = ids(records, "agent_runs");
    const activeRuns = await tx`
      SELECT id FROM agent_runs
      WHERE owner_key='local' AND id=ANY(${runIds}::uuid[]) AND cleanup_pending
      LIMIT 1
    `;
    if (activeRuns.length)
      throw new Error("selected recovery has pending runner cleanup");
    const importIds = ids(records, "import_batches");
    const activeImports = await tx`
      SELECT 1 FROM import_batches WHERE owner_key='local'
        AND id=ANY(${importIds}::uuid[])
        AND (lease_owner IS NOT NULL OR lease_expires_at IS NOT NULL)
      LIMIT 1
    `;
    if (activeImports.length)
      throw new Error("selected recovery has active import lease");
    const discovered = await associatedIds(tx, records);
    const expanded = { ...selection };
    let changed = false;
    for (const [kind, values] of Object.entries(discovered)) {
      const old = expanded[kind] ?? [];
      const union = [...new Set([...old, ...values])];
      if (union.length > old.length) {
        expanded[kind] = union;
        changed = true;
      }
    }
    if (!changed) return { selection, records };
    selection = normalizeRecoverySelection(expanded);
  }
}
