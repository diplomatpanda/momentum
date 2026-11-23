import { createHash } from "node:crypto";
import type { getDb } from "./client";
import {
  CoordinatorPersistenceError,
  validateCoordinatorPersistenceRecipe,
  type CoordinatorPersistenceRecipe,
  type CoordinatorRunScope,
  type CoordinatorPersistenceScope,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "../coordinator-persistence.ts";

type Tx = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;

export class CoordinatorReadError extends Error {
  readonly reason: "not_found" | "integrity";

  constructor(
    message: string,
    reason: CoordinatorReadError["reason"] = "integrity",
  ) {
    super(message);
    this.name = "CoordinatorReadError";
    this.reason = reason;
  }
}

export type CoordinatorOwnerReview = {
  run: {
    id: string;
    requestId: string;
    status: string;
    reviewState: string | null;
    version: number;
    scenario: string;
    adapterId: string;
    createdAt: string;
    finishedAt: string | null;
  };
  request: {
    id: string;
    requestId: string;
    question: string;
    scope: CoordinatorPersistenceScope;
  };
  selection: {
    proposalVersion: number;
    immutableArtifactChecksum: string;
    selectionFingerprint: string;
    sourceRefs: CoordinatorPersistenceScope["sourceRefs"];
  };
  artifact: {
    body: string;
    checksum: string;
  };
  events: CoordinatorPersistenceRecipe["events"];
};

function stringValue(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string" || value.length === 0)
    throw new CoordinatorReadError(`Coordinator row is missing ${key}.`);
  return value;
}

function literalValue<T extends string>(
  row: Row,
  key: string,
  expected: T,
): T {
  if (row[key] !== expected)
    integrity(`Coordinator row has an invalid ${key}.`);
  return expected;
}

function nullValue(row: Row, key: string): null {
  if (row[key] !== null)
    integrity(`Coordinator row has an unexpected ${key}.`);
  return null;
}

function literalNumber<T extends number>(
  row: Row,
  key: string,
  expected: T,
): T {
  if (Number(row[key]) !== expected)
    integrity(`Coordinator row has an invalid ${key}.`);
  return expected;
}

function dateValue(row: Row, key: string): string {
  const value = row[key];
  if (!(value instanceof Date) || Number.isNaN(value.getTime()))
    throw new CoordinatorReadError(`Coordinator row has an invalid ${key}.`);
  return value.toISOString();
}

function nullableDateValue(row: Row, key: string): string | null {
  if (row[key] == null) return null;
  return dateValue(row, key);
}

function sha256(value: string): string {
  return createHash("sha256").update(Buffer.from(value, "utf8")).digest("hex");
}

function integrity(message: string): never {
  throw new CoordinatorReadError(message, "integrity");
}

function recipeFromRows(
  run: Row,
  events: Row[],
  artifact: Row | undefined,
): CoordinatorPersistenceRecipe {
  if (!artifact) integrity("Coordinator run has no immutable artifact.");
  const body = stringValue(artifact, "body");
  const checksum = stringValue(artifact, "checksum").toLowerCase();
  if (sha256(body) !== checksum)
    integrity("Coordinator artifact checksum does not match its body.");

  const normalizedEvents = events.map((event) => {
    const base = {
      sequence: Number(event.sequence),
      type: String(event.type),
      payload: event.payload,
    };
    return event.request_id == null
      ? base
      : { ...base, requestId: String(event.request_id) };
  });
  try {
    return validateCoordinatorPersistenceRecipe({
      request: {
        id: stringValue(run, "assistant_request_id_row"),
        requestId: stringValue(run, "logical_request_id"),
        kind: "coordinator",
        question: stringValue(run, "question"),
        scope: run.request_scope as CoordinatorPersistenceScope,
        fingerprint: stringValue(run, "fingerprint"),
        destination: literalValue(run, "destination", "mock"),
      },
      run: {
        id: stringValue(run, "run_id"),
        requestId: stringValue(run, "attempt_request_id"),
        assistantRequestId: stringValue(run, "assistant_request_id_row"),
        runKind: literalValue(run, "run_kind", "assistant_coordinator"),
        scope: run.run_scope as CoordinatorRunScope,
        scenario: literalValue(run, "scenario", "draft"),
        adapterId: literalValue(run, "adapter_id", "mock"),
        questId: nullValue(run, "quest_id"),
        contentItemId: nullValue(run, "content_item_id"),
        status: literalValue(run, "status", "completed"),
        reviewState: literalValue(run, "review_state", "pending"),
        version: literalNumber(run, "run_version", 2),
      },
      artifact: { body, checksum },
      events: normalizedEvents as CoordinatorPersistenceRecipe["events"],
    });
  } catch (error) {
    if (error instanceof CoordinatorPersistenceError)
      integrity(error.message);
    throw error;
  }
}

/**
 * Read one owner-local coordinator review without using generic Movement
 * scope parsing. The artifact is returned only after its stored SHA-256 and
 * complete immutable persistence recipe validate.
 */
export async function readCoordinatorOwnerReviewInTransaction(
  tx: Tx,
  runId: string,
): Promise<CoordinatorOwnerReview | null> {
  const [run] = await tx`
    SELECT
      r.id AS run_id,
      r.request_id AS attempt_request_id,
      r.assistant_request_id AS assistant_request_id_row,
      r.run_kind,
      r.scope AS run_scope,
      r.scenario,
      r.adapter_id,
      r.quest_id,
      r.content_item_id,
      r.status,
      r.review_state,
      r.version AS run_version,
      r.created_at AS run_created_at,
      r.finished_at AS run_finished_at,
      ar.request_id AS logical_request_id,
      ar.kind AS request_kind,
      ar.question,
      ar.scope AS request_scope,
      ar.fingerprint,
      ar.destination
    FROM agent_runs r
    JOIN assistant_requests ar
      ON ar.id = r.assistant_request_id
     AND ar.owner_key = r.owner_key
    JOIN agents a
      ON a.id = r.agent_id
     AND a.owner_key = r.owner_key
    WHERE r.id = ${runId}
      AND r.owner_key = 'local'
      AND r.run_kind = 'assistant_coordinator'
      AND ar.kind = 'coordinator'
      AND a.template_id = 'movement'
  `;
  if (!run) return null;

  const events = await tx`
    SELECT sequence,type,payload,request_id
    FROM run_events
    WHERE run_id = ${run.run_id}
    ORDER BY sequence
  `;
  const [artifact] = await tx`
    SELECT body,checksum
    FROM run_artifacts
    WHERE run_id = ${run.run_id}
  `;
  const recipe = recipeFromRows(
    run as Row,
    events as Row[],
    artifact as Row | undefined,
  );
  const scope = recipe.request.scope;
  return {
    run: {
      id: recipe.run.id,
      requestId: recipe.run.requestId,
      status: recipe.run.status,
      reviewState: recipe.run.reviewState,
      version: recipe.run.version,
      scenario: recipe.run.scenario,
      adapterId: recipe.run.adapterId,
      createdAt: dateValue(run as Row, "run_created_at"),
      finishedAt: nullableDateValue(run as Row, "run_finished_at"),
    },
    request: {
      id: recipe.request.id,
      requestId: recipe.request.requestId,
      question: recipe.request.question,
      scope,
    },
    selection: {
      proposalVersion: scope.proposalVersion,
      immutableArtifactChecksum: scope.immutableArtifactChecksum,
      selectionFingerprint: scope.selectionFingerprint,
      sourceRefs: scope.sourceRefs,
    },
    artifact: recipe.artifact,
    events: recipe.events,
  };
}

export async function readCoordinatorOwnerReview(
  runId: string,
): Promise<CoordinatorOwnerReview | null> {
  const { getDb } = await import("./client");
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", (tx) =>
    readCoordinatorOwnerReviewInTransaction(tx, runId),
  );
}
