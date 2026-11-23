import {
  CODEX_HARNESS,
  CURSOR_HARNESS,
  MOCK_HARNESS,
  OPENCODE_GO_HARNESS,
  OPENCODE_HARNESS,
} from "../harness";
import type { RunReviewState, RunScope } from "../runs";
import {
  deriveRunProvenance,
  type ComparisonDecision,
  type RunComparison,
} from "../run-provenance";
import type { getDb } from "./client";

type Sql = ReturnType<typeof getDb>["sql"];

const harnesses = [
  MOCK_HARNESS,
  OPENCODE_HARNESS,
  OPENCODE_GO_HARNESS,
  CODEX_HARNESS,
  CURSOR_HARNESS,
];

const date = (value: unknown) =>
  value instanceof Date ? value.toISOString() : String(value);
const nullableString = (value: unknown) =>
  value == null ? null : String(value);

function harnessName(id: string) {
  return harnesses.find((harness) => harness.id === id)?.name ?? id;
}

function decision(
  state: unknown,
  payload: unknown,
  createdAt: unknown,
): ComparisonDecision {
  const event = payload && typeof payload === "object" ? payload : {};
  const feedback =
    typeof (event as Record<string, unknown>).note === "string"
      ? String((event as Record<string, unknown>).note)
      : null;
  return {
    state: String(state) as RunReviewState,
    feedback,
    createdAt: date(createdAt),
  };
}

function companionName(value: unknown) {
  if (!value || typeof value !== "object") return "";
  const companion = (value as { companion?: unknown }).companion;
  if (!companion || typeof companion !== "object") return "";
  const name = (companion as { name?: unknown }).name;
  return typeof name === "string" ? name : "";
}

/**
 * Read only a genuine revision relationship. previous_run_id alone is not
 * enough because retries also point at an earlier attempt.
 */
export async function readRunComparison(
  tx: Sql,
  runId: string,
): Promise<RunComparison | null> {
  const [row] = await tx`
    SELECT child.id, child.previous_run_id, child.review_state AS child_review_state,
           prior.id AS prior_id, prior.previous_run_id AS prior_previous_run_id,
           prior.adapter_id AS prior_adapter_id, prior.model AS prior_model,
           prior.harness_version AS prior_harness_version,
           prior.scope AS prior_scope, prior.created_at AS prior_created_at,
           prior.finished_at AS prior_finished_at,
           prior.review_state AS prior_review_state,
           artifact.body AS prior_body, artifact.checksum AS prior_checksum,
           artifact.created_at AS prior_artifact_created_at,
           change.payload AS change_payload, change.created_at AS change_created_at
    FROM agent_runs child
    JOIN quests quest ON quest.id=child.quest_id AND quest.owner_key='local'
    JOIN agent_runs prior ON prior.id=child.previous_run_id
      AND prior.owner_key='local' AND prior.quest_id=child.quest_id
    JOIN run_events change ON change.run_id=prior.id
      AND change.type='changes_requested'
      AND change.payload->>'resultRunId'=child.id::text
    JOIN run_artifacts artifact ON artifact.run_id=prior.id
    WHERE child.id=${runId} AND child.owner_key='local'
      AND child.quest_id IS NOT NULL
    ORDER BY change.sequence DESC
    LIMIT 1
  `;
  if (!row) return null;

  const body = String(row.prior_body);
  const scope = row.prior_scope as RunScope | null;
  const feedback =
    row.change_payload &&
    typeof row.change_payload === "object" &&
    typeof (row.change_payload as Record<string, unknown>).note === "string"
      ? String((row.change_payload as Record<string, unknown>).note)
      : "";
  if (!feedback.trim()) return null;

  const priorDecision = decision(
    row.prior_review_state,
    row.change_payload,
    row.change_created_at,
  );
  const [currentEvent] = await tx`
    SELECT type,payload,created_at FROM run_events
    WHERE run_id=${runId} AND type IN ('accepted','discarded','changes_requested')
    ORDER BY sequence DESC LIMIT 1
  `;
  const currentDecision = currentEvent
    ? decision(
        currentEvent.type === "accepted"
          ? "accepted"
          : currentEvent.type === "discarded"
            ? "discarded"
            : row.child_review_state,
        currentEvent.payload,
        currentEvent.created_at,
      )
    : null;
  const priorHarnessId = String(row.prior_adapter_id);
  return {
    previous: {
      run: {
        id: String(row.prior_id),
        previousRunId: nullableString(row.prior_previous_run_id),
        companionName: companionName(row.prior_scope),
        harnessId: priorHarnessId,
        harnessName: harnessName(priorHarnessId),
        model: nullableString(row.prior_model),
        harnessVersion: nullableString(row.prior_harness_version),
        createdAt: date(row.prior_created_at),
        finishedAt: row.prior_finished_at ? date(row.prior_finished_at) : null,
      },
      artifact: {
        body,
        checksum: String(row.prior_checksum),
        createdAt: date(row.prior_artifact_created_at),
      },
      provenance: deriveRunProvenance(body, scope),
      decision: priorDecision,
    },
    feedback,
    requestedAt: date(row.change_created_at),
    currentDecision,
  };
}
