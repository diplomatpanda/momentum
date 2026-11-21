import { CODEX_HARNESS, CURSOR_HARNESS } from "../harness";
import type { RunReviewState, RunStatus } from "../runs";
import { getDb } from "./client";

type Row = Record<string, unknown>;
type Sql = ReturnType<typeof getDb>["sql"];

export type EnrichmentRunDetail = {
  run: {
    id: string;
    runKind: "library_enrichment";
    contentItemId: string;
    contentTitle: string;
    agentId: string;
    agentName: string;
    harnessId: string;
    harnessName: string;
    model: string | null;
    status: RunStatus;
    reviewState: RunReviewState | null;
    goal: string;
    previousRunId: string | null;
    version: number;
    error: string | null;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
  };
  events: {
    sequence: number;
    type: string;
    payload: Record<string, unknown>;
    createdAt: string;
  }[];
  artifact: { body: string; checksum: string; createdAt: string } | null;
  suggestion: {
    id: string;
    status: string;
    version: number;
    createdAt: string;
  } | null;
};

const harnessNames: Record<string, string> = {
  mock: "Local simulation",
  opencode: "OpenCode",
  "opencode-go": "OpenCode Go",
  codex: CODEX_HARNESS.name,
  cursor: CURSOR_HARNESS.name,
};

function stringValue(value: unknown) {
  return value == null ? null : String(value);
}

function dateValue(value: unknown) {
  return value == null
    ? null
    : value instanceof Date
      ? value.toISOString()
      : String(value);
}

function runFromRow(row: Row): EnrichmentRunDetail["run"] {
  const harnessId = String(row.adapter_id);
  return {
    id: String(row.id),
    runKind: "library_enrichment",
    contentItemId: String(row.content_item_id),
    contentTitle: String(row.content_title),
    agentId: String(row.agent_id),
    agentName: String(row.agent_name),
    harnessId,
    harnessName: harnessNames[harnessId] ?? harnessId,
    model: stringValue(row.model),
    status: String(row.status) as RunStatus,
    reviewState: stringValue(row.review_state) as RunReviewState | null,
    goal: String(
      (row.scope as { goal?: unknown } | null)?.goal ?? "Library enrichment",
    ),
    previousRunId: stringValue(row.previous_run_id),
    version: Number(row.version),
    error: stringValue(row.error_message),
    createdAt: String(
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : row.created_at,
    ),
    startedAt: dateValue(row.started_at),
    finishedAt: dateValue(row.finished_at),
  };
}

export async function getRunKind(
  id: string,
): Promise<"quest" | "library_enrichment" | null> {
  const { sql } = getDb();
  const [row] =
    await sql`SELECT run_kind FROM agent_runs WHERE id=${id} AND owner_key='local'`;
  return row ? (String(row.run_kind) as "quest" | "library_enrichment") : null;
}

export async function getEnrichmentRunDetail(
  id: string,
): Promise<EnrichmentRunDetail | null> {
  const { sql } = getDb();
  return sql.begin(
    "isolation level repeatable read read only",
    async (tx: Sql) => {
      const [run] = await tx`
      SELECT r.*,a.name AS agent_name,c.title AS content_title
      FROM agent_runs r
      JOIN agents a ON a.id=r.agent_id
      JOIN content_items c ON c.id=r.content_item_id
      WHERE r.id=${id} AND r.owner_key='local' AND a.owner_key='local'
        AND r.run_kind='library_enrichment' AND c.owner_key='local'
    `;
      if (!run) return null;
      const [events, [artifact], [suggestion]] = await Promise.all([
        tx`SELECT sequence,type,payload,created_at FROM run_events WHERE run_id=${id} ORDER BY sequence`,
        tx`SELECT body,checksum,created_at FROM run_artifacts WHERE run_id=${id}`,
        tx`SELECT id,status,version,created_at FROM library_suggestions WHERE run_id=${id} AND owner_key='local' ORDER BY created_at DESC LIMIT 1`,
      ]);
      return {
        run: runFromRow(run),
        events: events.map((event) => ({
          sequence: Number(event.sequence),
          type: String(event.type),
          payload: event.payload as Record<string, unknown>,
          createdAt: String(
            event.created_at instanceof Date
              ? event.created_at.toISOString()
              : event.created_at,
          ),
        })),
        artifact: artifact
          ? {
              body: String(artifact.body),
              checksum: String(artifact.checksum),
              createdAt: String(
                artifact.created_at instanceof Date
                  ? artifact.created_at.toISOString()
                  : artifact.created_at,
              ),
            }
          : null,
        suggestion: suggestion
          ? {
              id: String(suggestion.id),
              status: String(suggestion.status),
              version: Number(suggestion.version),
              createdAt: String(
                suggestion.created_at instanceof Date
                  ? suggestion.created_at.toISOString()
                  : suggestion.created_at,
              ),
            }
          : null,
      };
    },
  );
}
