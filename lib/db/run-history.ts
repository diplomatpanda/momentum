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
  query?: string;
  from?: string;
  to?: string;
};

export type RunHistoryRecord = {
  id: string;
  runKind: "quest" | "library_enrichment" | "assistant_guide";
  targetId: string;
  targetTitle: string;
  rootId: string;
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
  observedAt: number;
  records: RunHistoryRecord[];
  total: number;
  page: number;
  pageSize: number;
  hasOlder: boolean;
  lane: RunHistoryLane;
  filters: Pick<
    RunHistoryFilters,
    "agentId" | "harnessId" | "status" | "query" | "from" | "to"
  >;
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
    rootId: String(row.root_id ?? row.id),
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
  const byText = filters.query
    ? sql`AND (
    strpos(lower(COALESCE(q.title, c.title, r.scope->>'questTitle', '')), lower(${filters.query})) > 0 OR
    strpos(lower(COALESCE(r.scope->>'goal','')), lower(${filters.query})) > 0)`
    : sql``;
  const since = filters.from
    ? sql`AND r.created_at >= (${filters.from}::date::timestamp AT TIME ZONE 'UTC')`
    : sql``;
  const until = filters.to
    ? sql`AND r.created_at < ((${filters.to}::date + 1)::timestamp AT TIME ZONE 'UTC')`
    : sql``;
  const countsWhere = sql`
    WHERE r.owner_key='local' AND a.owner_key='local'
      AND a.template_id <> 'movement'
      AND r.run_kind IN ('quest','library_enrichment')
      ${agent} ${harness} ${status} ${byText} ${since} ${until}
  `;
  const where = sql`${countsWhere} ${laneWhere(sql, lane)}`;
  const offset = (page - 1) * PAGE_SIZE;
  const matches = sql`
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
`;
  const pageRows =
    lane === "review"
      ? sql`${matches} ORDER BY r.created_at DESC,r.id DESC LIMIT ${PAGE_SIZE} OFFSET ${offset}`
      : sql`
    WITH RECURSIVE lineage(id,root_id) AS (
      SELECT id,id FROM agent_runs WHERE owner_key='local' AND previous_run_id IS NULL
      UNION ALL SELECT r.id,p.root_id FROM agent_runs r JOIN lineage p ON p.id=r.previous_run_id WHERE r.owner_key='local'
    ), matches AS (${matches}), grouped AS (
      SELECT m.*,COALESCE(l.root_id,m.id) AS root_id FROM matches m LEFT JOIN lineage l ON l.id=m.id
    ), page_roots AS (
      SELECT root_id,MAX(created_at) AS newest,COUNT(*) OVER() AS group_count FROM grouped
      GROUP BY root_id ORDER BY newest DESC,root_id DESC LIMIT ${PAGE_SIZE} OFFSET ${offset}
    ) SELECT g.*,p.group_count FROM page_roots p JOIN grouped g ON g.root_id=p.root_id
      ORDER BY p.newest DESC,p.root_id DESC,g.created_at DESC,g.id DESC`;
  const [rows, countRows, agentRows] = await Promise.all([
    pageRows,
    sql`
      SELECT COUNT(*)::int AS history,
        (COUNT(*) FILTER (WHERE r.status='completed' AND r.review_state='pending'))::int AS review
      FROM agent_runs r JOIN agents a ON a.id=r.agent_id
      ${filters.query ? sql`LEFT JOIN quests q ON q.id=r.quest_id LEFT JOIN content_items c ON c.id=r.content_item_id` : sql``}
      ${countsWhere}
    `,
    sql`
      SELECT DISTINCT a.id,a.name FROM agents a
      JOIN agent_runs r ON r.agent_id=a.id
      WHERE a.owner_key='local' AND r.owner_key='local'
        AND a.template_id <> 'movement'
      ORDER BY a.name,a.id
    `,
  ]);
  return {
    observedAt: Date.now(),
    records: rows.map(rowToRecord),
    total: Number(countRows[0]?.[lane] ?? 0),
    page,
    pageSize: PAGE_SIZE,
    hasOlder:
      page * PAGE_SIZE <
      Number(
        lane === "history"
          ? (rows[0]?.group_count ?? 0)
          : (countRows[0]?.review ?? 0),
      ),
    lane,
    filters: {
      query: filters.query,
      from: filters.from,
      to: filters.to,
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
      review: Number(countRows[0]?.review ?? 0),
      history: Number(countRows[0]?.history ?? 0),
    },
  };
}
