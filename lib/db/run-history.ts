import { BUILT_IN_HARNESSES, getHarnessName } from "../harness";
import type { RunReviewState, RunStatus } from "../runs";
import { getDb } from "./client";

type Row = Record<string, unknown>;
type Sql = ReturnType<typeof getDb>["sql"];

export type RunHistoryLane = "review" | "history";

export type RunHistoryFilters = {
  lane?: RunHistoryLane;
  agentId?: string;
  harnessId?: string;
  status?: RunStatus;
  page?: number;
};

export type RunHistoryRecord = {
  id: string;
  runKind: "quest" | "library_enrichment" | "assistant_guide";
  targetId: string;
  targetTitle: string;
  targetHref: string;
  agentId: string;
  agentName: string;
  harnessId: string;
  harnessName: string;
  model: string | null;
  status: RunStatus;
  reviewState: RunReviewState | null;
  goal: string;
  previousRunId: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type RunHistoryResult = {
  records: RunHistoryRecord[];
  total: number;
  page: number;
  pageSize: number;
  lane: RunHistoryLane;
  filters: Pick<RunHistoryFilters, "agentId" | "harnessId" | "status">;
  agents: { id: string; name: string }[];
  harnesses: { id: string; name: string }[];
  laneCounts: { review: number; history: number };
};

const PAGE_SIZE = 25;
function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

function nullableDate(value: unknown) {
  return value == null ? null : date(value);
}

function nullableString(value: unknown) {
  return value == null ? null : String(value);
}

function rowToRecord(row: Row): RunHistoryRecord {
  const runKind = String(row.run_kind) as RunHistoryRecord["runKind"];
  const targetId = String(
    runKind === "quest"
      ? row.quest_id
      : runKind === "library_enrichment"
        ? row.content_item_id
        : row.assistant_request_id,
  );
  return {
    id: String(row.id),
    runKind,
    targetId,
    targetTitle: String(row.target_title ?? "Untitled run"),
    targetHref:
      runKind === "quest"
        ? `/tasks/${targetId}`
        : runKind === "library_enrichment"
          ? `/library/${targetId}`
          : `/movement?request=${targetId}`,
    agentId: String(row.agent_id),
    agentName: String(row.agent_name),
    harnessId: String(row.adapter_id),
    harnessName: getHarnessName(String(row.adapter_id)),
    model: nullableString(row.model),
    status: String(row.status) as RunStatus,
    reviewState:
      row.review_state == null
        ? null
        : (String(row.review_state) as RunReviewState),
    goal: String(
      (row.scope as { goal?: unknown } | null)?.goal ?? "No goal recorded",
    ),
    previousRunId: nullableString(row.previous_run_id),
    createdAt: date(row.created_at),
    startedAt: nullableDate(row.started_at),
    finishedAt: nullableDate(row.finished_at),
  };
}

function laneWhere(sql: Sql, lane: RunHistoryLane) {
  if (lane === "history") return sql``;
  return sql`AND r.status='completed' AND r.review_state='pending'`;
}

export async function getRunHistory(
  filters: RunHistoryFilters = {},
): Promise<RunHistoryResult> {
  const { sql } = getDb();
  const lane = filters.lane === "history" ? "history" : "review";
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const agent = filters.agentId
    ? sql`AND r.agent_id=${filters.agentId}::uuid`
    : sql``;
  const harness = filters.harnessId
    ? sql`AND r.adapter_id=${filters.harnessId}`
    : sql``;
  const status = filters.status ? sql`AND r.status=${filters.status}` : sql``;
  const where = sql`
    WHERE r.owner_key='local' AND a.owner_key='local'
      AND a.template_id <> 'movement'
      AND r.run_kind IN ('quest','library_enrichment')
    ${laneWhere(sql, lane)} ${agent} ${harness} ${status}
  `;
  const countsWhere = sql`
    WHERE r.owner_key='local' AND a.owner_key='local'
      AND a.template_id <> 'movement'
      AND r.run_kind IN ('quest','library_enrichment')
      ${agent} ${harness} ${status}
  `;
  const offset = (page - 1) * PAGE_SIZE;
  const [rows, countRows, agentRows, reviewCountRows, historyCountRows] =
    await Promise.all([
      sql`
      SELECT r.id,r.run_kind,r.quest_id,r.content_item_id,r.assistant_request_id,r.agent_id,a.name AS agent_name,
             r.adapter_id,r.model,r.status,r.review_state,r.scope,r.previous_run_id,
             r.created_at,r.started_at,r.finished_at,
             COALESCE(q.title,c.title,ar.question,r.scope->>'questTitle','Untitled run') AS target_title
      FROM agent_runs r
      JOIN agents a ON a.id=r.agent_id
      LEFT JOIN quests q ON q.id=r.quest_id
      LEFT JOIN content_items c ON c.id=r.content_item_id
      LEFT JOIN assistant_requests ar ON ar.id=r.assistant_request_id
      ${where}
      ORDER BY r.created_at DESC,r.id DESC
      LIMIT ${PAGE_SIZE} OFFSET ${offset}
    `,
      sql`
      SELECT COUNT(*)::int AS count
      FROM agent_runs r JOIN agents a ON a.id=r.agent_id
      ${where}
    `,
      sql`
      SELECT DISTINCT a.id,a.name FROM agents a
      JOIN agent_runs r ON r.agent_id=a.id
      WHERE a.owner_key='local' AND r.owner_key='local'
        AND a.template_id <> 'movement'
      ORDER BY a.name,a.id
    `,
      sql`
      SELECT COUNT(*)::int AS count
      FROM agent_runs r JOIN agents a ON a.id=r.agent_id
      ${countsWhere} AND r.status='completed' AND r.review_state='pending'
    `,
      sql`
      SELECT COUNT(*)::int AS count
      FROM agent_runs r JOIN agents a ON a.id=r.agent_id
      ${countsWhere}
    `,
    ]);
  return {
    records: rows.map(rowToRecord),
    total: Number(countRows[0]?.count ?? 0),
    page,
    pageSize: PAGE_SIZE,
    lane,
    filters: {
      agentId: filters.agentId,
      harnessId: filters.harnessId,
      status: filters.status,
    },
    agents: agentRows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
    })),
    harnesses: BUILT_IN_HARNESSES.map(({ id, name }) => ({ id, name })),
    laneCounts: {
      review: Number(reviewCountRows[0]?.count ?? 0),
      history: Number(historyCountRows[0]?.count ?? 0),
    },
  };
}
