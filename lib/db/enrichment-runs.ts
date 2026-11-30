import { getHarnessName } from "../harness";
import { movementModeForRun, type MovementRunKind } from "../movement-contract";
import type { RunDetail, RunReviewState, RunStatus } from "../runs";
import { getDb } from "./client";
import { readRunOutput } from "./run-output";

type Row = Record<string, unknown>;
type Sql = ReturnType<typeof getDb>["sql"];
type EnrichmentSuggestion = {
  tags?: { label: string; reason?: string }[];
  projects?: { projectId: string; reason?: string }[];
};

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
  suggestion: {
    id: string;
    status: string;
    version: number;
    createdAt: string;
    structured: EnrichmentSuggestion | null;
    projectCandidates: { id: string; name: string; state: string }[];
    existingTags: string[];
    existingProjects: { id: string; name: string; state: string }[];
  } | null;
} & Pick<RunDetail, "events" | "artifact">;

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
    harnessName: getHarnessName(harnessId),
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
): Promise<
  | "quest"
  | "library_enrichment"
  | "assistant_guide"
  | MovementRunKind
  | "unsupported"
  | null
> {
  const { sql } = getDb();
  const [row] =
    await sql`SELECT run_kind FROM agent_runs WHERE id=${id} AND owner_key='local'`;
  if (!row) return null;
  const kind = String(row.run_kind);
  if (
    kind === "quest" ||
    kind === "library_enrichment" ||
    kind === "assistant_guide"
  )
    return kind;
  return movementModeForRun(kind) ? (kind as MovementRunKind) : "unsupported";
}

export async function getRetainedRunMetadata(id: string) {
  const { sql } = getDb();
  const [row] =
    await sql`SELECT run_kind, status, created_at, content_item_id, quest_id
    FROM agent_runs WHERE id=${id} AND owner_key='local'`;
  if (!row) return null;
  return {
    kind: String(row.run_kind),
    status: String(row.status),
    createdAt: dateValue(row.created_at),
    origin: row.quest_id
      ? "/tasks/" + String(row.quest_id)
      : row.content_item_id
        ? "/library/" + String(row.content_item_id)
        : null,
  };
}

export async function getEnrichmentRunDetail(
  id: string,
): Promise<EnrichmentRunDetail | null> {
  const { sql } = getDb();
  return sql.begin(
    "isolation level repeatable read read only",
    async (tx: Sql) => {
      const [run] = await tx`
      SELECT r.*,a.name AS agent_name,c.title AS content_title,c.tags AS content_tags
      FROM agent_runs r
      JOIN agents a ON a.id=r.agent_id
      JOIN content_items c ON c.id=r.content_item_id
      WHERE r.id=${id} AND r.owner_key='local' AND a.owner_key='local'
        AND r.run_kind='library_enrichment' AND c.owner_key='local'
    `;
      if (!run) return null;
      const [output, [suggestion], existingProjects] = await Promise.all([
        readRunOutput(tx, id),
        tx`SELECT id,status,version,created_at,suggestion_json,project_candidates FROM library_suggestions WHERE run_id=${id} AND owner_key='local' ORDER BY created_at DESC LIMIT 1`,
        tx`SELECT p.id,p.name,p.state
            FROM project_library_items l
            JOIN projects p ON p.id=l.project_id AND p.owner_key='local'
            WHERE l.item_id=${run.content_item_id} AND l.owner_key='local'
            ORDER BY p.name,p.id`,
      ]);
      return {
        run: runFromRow(run),
        ...output,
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
              structured:
                suggestion.suggestion_json as EnrichmentSuggestion | null,
              projectCandidates: Array.isArray(suggestion.project_candidates)
                ? (suggestion.project_candidates as {
                    id: string;
                    name: string;
                    state: string;
                  }[])
                : [],
              existingTags: Array.isArray(run.content_tags)
                ? (run.content_tags as unknown[]).filter(
                    (tag): tag is string => typeof tag === "string",
                  )
                : [],
              existingProjects: existingProjects.map((project) => ({
                id: String(project.id),
                name: String(project.name),
                state: String(project.state),
              })),
            }
          : null,
      };
    },
  );
}
