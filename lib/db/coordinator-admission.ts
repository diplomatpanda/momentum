import { randomUUID } from "node:crypto";
import type { getDb } from "./client";
import {
  preflightCoordinatorTx,
  type CoordinatorPreflightInput,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "./coordinator-preflight.ts";
import {
  buildCoordinatorPersistenceRecipe,
  compareCoordinatorReplay,
  CoordinatorPersistenceError,
  type CoordinatorPersistenceInput,
  type CoordinatorPersistenceRecipe,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "../coordinator-persistence.ts";

type Tx = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;

export type CoordinatorAdmissionInput = Omit<
  CoordinatorPersistenceInput,
  "preflight"
> & {
  preflight: CoordinatorPreflightInput;
};

export type CoordinatorAdmissionResult = {
  created: boolean;
  recipe: CoordinatorPersistenceRecipe;
};

function fail(
  reason: "request_conflict" | "integrity",
  message: string,
): never {
  throw new CoordinatorPersistenceError(message, reason);
}

function stringValue(row: Row, key: string) {
  const value = row[key];
  if (typeof value !== "string" || !value) fail("integrity", `Missing ${key}.`);
  return value;
}

async function loadPersistedRecipe(tx: Tx, requestId: string) {
  const [row] = await tx`
    SELECT
      ar.id AS request_id,
      ar.request_id AS logical_request_id,
      ar.kind AS request_kind,
      ar.question,
      ar.scope AS request_scope,
      ar.fingerprint,
      ar.destination,
      r.id AS run_id,
      r.request_id AS attempt_request_id,
      r.assistant_request_id,
      r.agent_id,
      r.run_kind,
      r.scope AS run_scope,
      r.scenario,
      r.adapter_id,
      r.quest_id,
      r.content_item_id,
      r.status,
      r.review_state,
      r.version AS run_version
    FROM assistant_requests ar
    LEFT JOIN agent_runs r
      ON r.assistant_request_id = ar.id AND r.owner_key = ar.owner_key
    WHERE ar.owner_key = 'local' AND ar.request_id = ${requestId}
    ORDER BY r.created_at DESC NULLS LAST, r.id DESC
    LIMIT 1
    FOR UPDATE OF ar
  `;
  if (!row) return null;
  if (row.request_kind !== "coordinator")
    fail(
      "request_conflict",
      "Request ID belongs to a non-coordinator request.",
    );
  if (!row.run_id) fail("integrity", "Coordinator request has no run.");

  const events = await tx`
    SELECT sequence, type, request_id, payload
    FROM run_events
    WHERE run_id = ${row.run_id}
    ORDER BY sequence
  `;
  const [artifact] = await tx`
    SELECT body, checksum
    FROM run_artifacts
    WHERE run_id = ${row.run_id}
  `;
  if (!artifact) fail("integrity", "Coordinator run has no artifact.");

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
  return {
    agentId: stringValue(row, "agent_id"),
    recipe: {
      request: {
        id: stringValue(row, "request_id"),
        requestId: stringValue(row, "logical_request_id"),
        kind: row.request_kind,
        question: row.question,
        scope: row.request_scope,
        fingerprint: row.fingerprint,
        destination: row.destination,
      },
      run: {
        id: stringValue(row, "run_id"),
        requestId: stringValue(row, "attempt_request_id"),
        assistantRequestId: stringValue(row, "assistant_request_id"),
        runKind: row.run_kind,
        scope: row.run_scope,
        scenario: row.scenario,
        adapterId: row.adapter_id,
        questId: row.quest_id,
        contentItemId: row.content_item_id,
        status: row.status,
        reviewState: row.review_state,
        version: Number(row.run_version),
      },
      artifact: {
        body: artifact.body,
        checksum: artifact.checksum,
      },
      events: normalizedEvents,
    } as CoordinatorPersistenceRecipe,
  };
}

/**
 * Admit one deterministic MockAdapter coordinator result. The caller must
 * invoke this with a transaction; source preflight, replay comparison, and
 * request/run/event/artifact writes share that transaction and snapshot.
 */
export async function admitCoordinatorInTransaction(
  tx: Tx,
  input: CoordinatorAdmissionInput,
): Promise<CoordinatorAdmissionResult> {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId}, 131))`;

  const checked = await preflightCoordinatorTx(tx, input.preflight);
  const candidate = buildCoordinatorPersistenceRecipe({
    assistantRequestId: input.assistantRequestId,
    requestId: input.requestId,
    attemptRequestId: input.attemptRequestId,
    question: input.question,
    fixtureRevision: input.fixtureRevision,
    preflight: checked,
  });

  const [movement] = await tx`
    SELECT id
    FROM agents
    WHERE owner_key = 'local' AND template_id = 'movement' AND enabled
    FOR SHARE
  `;
  if (!movement)
    fail("integrity", "The local Movement MockAdapter is unavailable.");

  const existing = await loadPersistedRecipe(tx, input.requestId);
  if (existing) {
    if (existing.agentId !== String(movement.id))
      fail("integrity", "Coordinator run is bound to a different agent.");
    const replay = compareCoordinatorReplay(existing.recipe, candidate);
    return { created: false, recipe: replay.recipe };
  }

  const [attemptReplay] = await tx`
    SELECT assistant_request_id
    FROM agent_runs
    WHERE owner_key = 'local' AND request_id = ${candidate.run.requestId}
    FOR UPDATE
  `;
  if (attemptReplay)
    fail(
      "request_conflict",
      "Attempt request ID belongs to another coordinator run.",
    );

  await tx`
    INSERT INTO assistant_requests
      (id, owner_key, request_id, kind, question, scope, fingerprint, destination)
    VALUES
      (${candidate.request.id}, 'local', ${candidate.request.requestId},
       'coordinator', ${candidate.request.question},
       ${JSON.stringify(candidate.request.scope)}::text::jsonb,
       ${candidate.request.fingerprint}, 'mock')
  `;
  await tx`
    INSERT INTO agent_runs
      (id, owner_key, assistant_request_id, agent_id, request_id,
       quest_id, content_item_id, run_kind, scenario, scope, status,
       review_state, version, adapter_id)
    VALUES
      (${candidate.run.id}, 'local', ${candidate.request.id}, ${movement.id},
       ${candidate.run.requestId}, NULL, NULL, 'assistant_coordinator',
       'draft', ${JSON.stringify(candidate.run.scope)}::text::jsonb,
       'queued', NULL, 1, 'mock')
  `;
  await tx`
    INSERT INTO run_events
      (id, run_id, sequence, type, payload, request_id)
    VALUES
      (${randomUUID()}, ${candidate.run.id}, 1, 'queued',
       ${JSON.stringify(candidate.events[0].payload)}::text::jsonb,
       ${candidate.run.requestId})
  `;
  await tx`
    INSERT INTO run_artifacts (id, run_id, body, checksum)
    VALUES
      (${randomUUID()}, ${candidate.run.id},
       ${candidate.artifact.body}, ${candidate.artifact.checksum})
  `;
  await tx`
    INSERT INTO run_events
      (id, run_id, sequence, type, payload, request_id)
    VALUES
      (${randomUUID()}, ${candidate.run.id}, 2, 'assistant_completed',
       ${JSON.stringify(candidate.events[1].payload)}::text::jsonb, NULL)
  `;
  await tx`
    UPDATE agent_runs
    SET status = 'completed', review_state = 'pending', version = 2,
        finished_at = now(), updated_at = now()
    WHERE id = ${candidate.run.id} AND status = 'queued' AND version = 1
  `;
  return { created: true, recipe: candidate };
}

export async function admitCoordinator(
  input: CoordinatorAdmissionInput,
): Promise<CoordinatorAdmissionResult> {
  const { getDb } = await import("./client");
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read", (tx) =>
    admitCoordinatorInTransaction(tx, input),
  );
}
