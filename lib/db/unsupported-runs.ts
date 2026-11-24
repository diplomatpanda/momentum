import { getDb } from "./client";

function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** Read-only compatibility detail for a run kind this release cannot execute. */
export async function getUnsupportedRunDetail(id: string) {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [run] = await tx`SELECT r.id,r.request_id,r.agent_id,r.adapter_id,
        r.status,r.review_state,r.version,r.created_at,r.started_at,r.finished_at,
        a.name AS agent_name
      FROM agent_runs r JOIN agents a ON a.id=r.agent_id
      WHERE r.id=${id} AND r.owner_key='local' AND a.owner_key='local'
        AND r.run_kind NOT IN ('quest','library_enrichment','assistant_guide',
          'assistant_guide_live','assistant_briefing','assistant_coordinator')`;
    if (!run) return null;
    return {
      run: {
        id: String(run.id),
        runKind: "unsupported" as const,
        requestId: String(run.request_id),
        agentId: String(run.agent_id),
        agentName: String(run.agent_name),
        harnessId: String(run.adapter_id),
        status: String(run.status),
        reviewState: run.review_state == null ? null : String(run.review_state),
        goal: "Unsupported run kind",
        version: Number(run.version),
        error: null,
        createdAt: date(run.created_at),
        startedAt: run.started_at == null ? null : date(run.started_at),
        finishedAt: run.finished_at == null ? null : date(run.finished_at),
      },
      events: [],
      artifact: null,
      workerAvailable: false,
      unsupported: true,
    };
  });
}
