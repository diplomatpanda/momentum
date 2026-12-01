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
import {
  coordinatorEffectiveProposal,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "./coordinator-edit.ts";
import {
  coordinatorEditPayloadChecksum,
  coordinatorSelectionFingerprint,
  selectionDescriptor,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "../coordinator-codec.ts";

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
    scope: CoordinatorPersistenceScope | Record<string, unknown>;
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
  proposal: ReturnType<typeof coordinatorEffectiveProposal>;
  targetLabels: Record<string, string>;
  events: CoordinatorPersistenceRecipe["events"];
};

function stringValue(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string" || value.length === 0)
    throw new CoordinatorReadError(`Coordinator row is missing ${key}.`);
  return value;
}

function literalValue<T extends string>(row: Row, key: string, expected: T): T {
  if (row[key] !== expected)
    integrity(`Coordinator row has an invalid ${key}.`);
  return expected;
}

function nullValue(row: Row, key: string): null {
  if (row[key] !== null) integrity(`Coordinator row has an unexpected ${key}.`);
  return null;
}

function coordinatorAdapter(row: Row): "mock" | "opencode" | "opencode-go" {
  const adapter = row.adapter_id;
  if (adapter !== "mock" && adapter !== "opencode" && adapter !== "opencode-go")
    integrity("Coordinator row has an invalid adapter.");
  const destination = row.destination;
  if (destination === "mock" && adapter !== "mock")
    integrity("Mock coordinator row has a non-mock adapter.");
  if (destination === "opencode" && adapter === "mock")
    integrity("OpenCode coordinator row has a mock adapter.");
  return adapter;
}

async function readTargetLabels(
  tx: Tx,
  proposal: ReturnType<typeof coordinatorEffectiveProposal>["proposal"],
) {
  const edits = [
    ...proposal.projectEdits,
    ...proposal.questEdits,
    ...proposal.prerequisiteEdits,
  ];
  const projectIds = edits.flatMap((edit) => {
    const value = edit.payload as Record<string, unknown>;
    return edit.kind === "project" && edit.targetId
      ? [edit.targetId]
      : edit.kind === "quest" && typeof value.projectId === "string"
        ? [value.projectId]
        : [];
  });
  const questIds = edits.flatMap((edit) => {
    const value = edit.payload as Record<string, unknown>;
    return edit.kind === "quest" && edit.targetId
      ? [edit.targetId]
      : edit.kind === "prerequisite"
        ? [value.questId, value.prerequisiteQuestId].filter(
            (id): id is string => typeof id === "string",
          )
        : [];
  });
  const [projects, quests] = await Promise.all([
    projectIds.length
      ? tx`SELECT id,name FROM projects
        WHERE owner_key='local' AND id IN ${tx(projectIds)}`
      : [],
    questIds.length
      ? tx`SELECT id,title FROM quests
        WHERE owner_key='local' AND id IN ${tx(questIds)}`
      : [],
  ]);
  return Object.fromEntries([
    ...projects.map((row) => [String(row.id), String(row.name)]),
    ...quests.map((row) => [String(row.id), String(row.title)]),
  ]);
}

function coordinatorDestination(row: Row): "mock" | "opencode" {
  if (row.destination !== "mock" && row.destination !== "opencode")
    integrity("Coordinator row has an invalid destination.");
  return row.destination;
}

function dateValue(row: Row, key: string): string {
  const value = row[key];
  const time =
    typeof value === "string"
      ? Date.parse(value)
      : Object.prototype.toString.call(value) === "[object Date]"
        ? Date.prototype.getTime.call(value)
        : NaN;
  if (!Number.isFinite(time))
    throw new CoordinatorReadError(`Coordinator row has an invalid ${key}.`);
  return new Date(time).toISOString();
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
    // Owner edits are an append-only extension of the immutable two-event
    // admission recipe. Validate the immutable base through the persistence
    // codec, then return the complete event chain to the review surface.
    const baseEvents = normalizedEvents.filter(
      (event) => event.type !== "coordinator_edit" && event.type !== "accepted",
    );
    // The immutable admission codec describes the initial pending review. A
    // later owner acceptance increments the run version and appends an
    // acceptance event; validate the same base recipe, then restore the
    // terminal review state/version for the read DTO.
    const validationRunState = {
      ...run,
      review_state: "pending",
      run_version: 2,
    };
    const validated = validateCoordinatorPersistenceRecipe({
      request: {
        id: stringValue(run, "assistant_request_id_row"),
        requestId: stringValue(run, "logical_request_id"),
        kind: "coordinator",
        question: stringValue(run, "question"),
        scope: run.request_scope as CoordinatorPersistenceScope,
        fingerprint: stringValue(run, "fingerprint"),
        destination: coordinatorDestination(run as Row),
      },
      run: {
        id: stringValue(validationRunState, "run_id"),
        requestId: stringValue(validationRunState, "attempt_request_id"),
        assistantRequestId: stringValue(run, "assistant_request_id_row"),
        runKind: literalValue(
          validationRunState,
          "run_kind",
          "assistant_coordinator",
        ),
        scope: run.run_scope as CoordinatorRunScope,
        scenario: literalValue(validationRunState, "scenario", "draft"),
        adapterId: coordinatorAdapter(validationRunState as Row),
        questId: nullValue(validationRunState, "quest_id"),
        contentItemId: nullValue(validationRunState, "content_item_id"),
        status: literalValue(validationRunState, "status", "completed"),
        reviewState: "pending",
        version: 2,
      },
      artifact: { body, checksum },
      events: baseEvents as CoordinatorPersistenceRecipe["events"],
    });
    return {
      ...validated,
      run: {
        ...validated.run,
        reviewState: String(run.review_state),
        version: Number(run.run_version),
      },
      events: normalizedEvents as CoordinatorPersistenceRecipe["events"],
    };
  } catch (error) {
    if (error instanceof CoordinatorPersistenceError) integrity(error.message);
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
  const normalizedEvents = (events as Row[]).map((event) => {
    const base = {
      sequence: Number(event.sequence),
      type: String(event.type),
      payload: event.payload,
    };
    return event.request_id == null
      ? base
      : { ...base, requestId: String(event.request_id) };
  });
  const recipe =
    run.destination === "opencode"
      ? null
      : recipeFromRows(
          run as Row,
          events as Row[],
          artifact as Row | undefined,
        );
  if (run.destination === "opencode") {
    const body = String(artifact?.body ?? "");
    const checksum = String(artifact?.checksum ?? "");
    if (sha256(body) !== checksum)
      integrity("Coordinator artifact checksum does not match its body.");
    const effective = coordinatorEffectiveProposal(
      body,
      normalizedEvents as Row[],
    );
    const proposal = effective.proposal;
    const proposalVersion = effective.proposalVersion;
    const targetLabels = await readTargetLabels(tx, proposal);
    const edits = [
      ...proposal.projectEdits,
      ...proposal.questEdits,
      ...proposal.prerequisiteEdits,
    ];
    const selection = selectionDescriptor({
      runId: String(run.run_id),
      proposalVersion,
      immutableArtifactChecksum: checksum,
      items: edits.map((edit) => ({
        itemId: edit.itemId,
        kind: edit.kind,
        targetId: edit.targetId,
        expectedVersion: edit.expectedVersion,
        payloadChecksum: coordinatorEditPayloadChecksum(edit),
      })),
    });
    return {
      run: {
        id: String(run.run_id),
        requestId: String(run.attempt_request_id),
        status: String(run.status),
        reviewState: run.review_state == null ? null : String(run.review_state),
        version: Number(run.run_version),
        scenario: String(run.scenario),
        adapterId: coordinatorAdapter(run as Row),
        createdAt: dateValue(run as Row, "run_created_at"),
        finishedAt: nullableDateValue(run as Row, "run_finished_at"),
      },
      request: {
        id: String(run.assistant_request_id_row),
        requestId: String(run.logical_request_id),
        question: String(run.question),
        scope: run.request_scope as Record<string, unknown>,
      },
      selection: {
        proposalVersion,
        immutableArtifactChecksum: checksum,
        selectionFingerprint:
          effective.selectionFingerprint ||
          coordinatorSelectionFingerprint(selection),
        sourceRefs: proposal.sourceRefs,
      },
      artifact: { body, checksum },
      proposal: {
        proposal,
        proposalVersion,
        selectionFingerprint:
          effective.selectionFingerprint ||
          coordinatorSelectionFingerprint(selection),
      },
      targetLabels,
      events: normalizedEvents as CoordinatorPersistenceRecipe["events"],
    };
  }
  if (!recipe) integrity("Coordinator review recipe is invalid.");
  const scope = recipe.request.scope;
  const effective = coordinatorEffectiveProposal(
    recipe.artifact.body,
    recipe.events as unknown as Row[],
  );
  const targetLabels = await readTargetLabels(tx, effective.proposal);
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
      proposalVersion: effective.proposalVersion,
      immutableArtifactChecksum: scope.immutableArtifactChecksum,
      selectionFingerprint:
        effective.selectionFingerprint || scope.selectionFingerprint,
      sourceRefs: scope.sourceRefs,
    },
    artifact: recipe.artifact,
    proposal: effective,
    targetLabels,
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
