import type { getDb } from "./db/client";
import type {
  CoordinatorAcceptanceInput,
  CoordinatorAcceptanceResult,
} from "./db/coordinator-acceptance";
import type {
  CoordinatorApplyOutcome,
  CoordinatorApplyResult,
} from "./db/coordinator-apply";
import type { CoordinatorOwnerReview } from "./db/coordinator-read";
import type {
  CoordinatorEditInput,
  CoordinatorEditResult,
} from "./db/coordinator-edit";
import { coordinatorProposalSelectionFingerprint } from "./db/coordinator-edit";
import { movementLiveEnabled } from "./movement-contract";
import type {
  MovementSourceRef,
  ReviewedMovementTarget,
} from "./movement-contract";
import {
  isItemId,
  readBoundedJson,
  rejectCrossOriginWrite,
  workspaceUnavailable,
} from "./db/http";
import { readMovementSources, readMovementTarget } from "./db/movement-sources";
import { WorkspaceError } from "./workspace";

type Tx = ReturnType<typeof getDb>["sql"];

/**
 * The HTTP surface is deliberately dark until the held schema and its
 * compatibility marker are released together. The default runtime must not
 * infer support from a partially installed table set.
 */
export const COORDINATOR_HTTP_SCHEMA_MARKER = "held-0033-0034";
/** Released marker accepted alongside the historical held-fixture marker. */
export const COORDINATOR_HTTP_RELEASED_SCHEMA_MARKER = "m17-0033-0034";

function coordinatorSchemaMarkerAccepted(value: string | undefined) {
  return (
    value === COORDINATOR_HTTP_SCHEMA_MARKER ||
    value === COORDINATOR_HTTP_RELEASED_SCHEMA_MARKER
  );
}

export class CoordinatorHttpUnavailable extends Error {
  constructor() {
    super("Coordinator review is unavailable.");
    this.name = "CoordinatorHttpUnavailable";
  }
}

export class MovementSchemaUnavailable extends Error {
  constructor() {
    super("Movement schema is unavailable.");
    this.name = "MovementSchemaUnavailable";
  }
}

export class CoordinatorHttpInputError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "CoordinatorHttpInputError";
  }
}

type CoordinatorHttpReview = CoordinatorOwnerReview & {
  applyResult?: CoordinatorApplyResult;
};

export type CoordinatorReviewDto = Omit<CoordinatorHttpReview, "events">;

export type CoordinatorHttpDependencies = {
  read: (runId: string) => Promise<CoordinatorHttpReview | null>;
  accept: (
    input: CoordinatorAcceptanceInput,
  ) => Promise<CoordinatorAcceptanceResult>;
  apply: (input: {
    requestId: string;
    runId: string;
  }) => Promise<CoordinatorApplyOutcome>;
  edit: (input: CoordinatorEditInput) => Promise<CoordinatorEditResult>;
  preview: (runId: string, selectedItemIds: string[]) => Promise<unknown>;
};

export type CoordinatorHttpHandlers = {
  get: (request: Request, runId: string) => Promise<Response>;
  accept: (request: Request, runId: string) => Promise<Response>;
  apply: (request: Request, runId: string) => Promise<Response>;
  edit: (request: Request, runId: string) => Promise<Response>;
  preview: (request: Request, runId: string) => Promise<Response>;
};

function noStoreHeaders() {
  return { "Cache-Control": "no-store" };
}

function jsonError(message: string, status: number) {
  return Response.json(
    { error: message },
    {
      status,
      headers: noStoreHeaders(),
    },
  );
}

function reviewDto(review: CoordinatorHttpReview): CoordinatorReviewDto {
  return {
    run: review.run,
    request: review.request,
    selection: review.selection,
    artifact: review.artifact,
    proposal: review.proposal,
    ...(review.applyResult ? { applyResult: review.applyResult } : {}),
  };
}

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new CoordinatorHttpInputError(
      "Send a JSON coordinator review action.",
    );
  return value as Record<string, unknown>;
}

function requestId(value: unknown): string {
  if (!isItemId(value))
    throw new CoordinatorHttpInputError("Provide a valid request ID.");
  return value;
}

function acceptanceInput(
  value: unknown,
  runId: string,
): CoordinatorAcceptanceInput {
  const body = objectBody(value);
  return {
    requestId: requestId(body.requestId),
    runId,
    expectedVersion: body.expectedVersion as number,
    proposalVersion: body.proposalVersion as number,
    immutableArtifactChecksum: body.immutableArtifactChecksum as string,
    selectionFingerprint: body.selectionFingerprint as string,
    selectedItemIds: body.selectedItemIds as string[],
  };
}

function applyInput(value: unknown, runId: string) {
  const body = objectBody(value);
  return { requestId: requestId(body.requestId), runId };
}

function editInput(value: unknown, runId: string): CoordinatorEditInput {
  const body = objectBody(value);
  return {
    requestId: requestId(body.requestId),
    runId,
    expectedVersion: body.expectedVersion as number,
    baseArtifactChecksum: body.baseArtifactChecksum as string,
    baseProposalVersion: body.baseProposalVersion as number,
    replace: body.replace,
  };
}

function mutationResult(
  result:
    | CoordinatorAcceptanceResult
    | CoordinatorApplyOutcome
    | CoordinatorEditResult,
) {
  return Response.json(result, {
    status: result.created ? 201 : 200,
    headers: noStoreHeaders(),
  });
}

function mapReadError(error: unknown): Response {
  if (
    error instanceof Error &&
    error.name === "CoordinatorReadError" &&
    (error as Error & { reason?: string }).reason === "not_found"
  )
    return jsonError("Coordinator review not found.", 404);
  return workspaceUnavailable();
}

function mapMutationError(error: unknown): Response {
  if (error instanceof CoordinatorHttpInputError)
    return jsonError(error.message, error.status);
  if (error instanceof WorkspaceError)
    return jsonError(error.message, error.status);
  if (error instanceof Error && error.name === "CoordinatorEditError") {
    const reason = (error as Error & { reason?: string }).reason;
    if (reason === "invalid") return jsonError(error.message, 400);
    if (reason === "conflict" || reason === "stale")
      return jsonError(error.message, 409);
    return workspaceUnavailable();
  }
  if (error instanceof Error && error.name === "CoordinatorAcceptanceError") {
    const reason = (error as Error & { reason?: string }).reason;
    if (reason === "invalid") return jsonError(error.message, 400);
    if (reason === "conflict" || reason === "stale")
      return jsonError(error.message, 409);
    return workspaceUnavailable();
  }
  if (error instanceof Error && error.name === "CoordinatorApplyError") {
    const reason = (error as Error & { reason?: string }).reason;
    if (reason === "invalid") return jsonError(error.message, 400);
    if (reason === "conflict" || reason === "stale" || reason === "unsupported")
      return jsonError(error.message, 409);
    return workspaceUnavailable();
  }
  return workspaceUnavailable();
}

function assertRunId(runId: string) {
  if (!isItemId(runId)) return jsonError("Coordinator review not found.", 404);
  return null;
}

async function coordinatorPayload(request: Request) {
  const { payload, tooLarge } = await readBoundedJson(request, 131072);
  if (tooLarge)
    throw new CoordinatorHttpInputError(
      "Coordinator request is too large.",
      413,
    );
  return payload;
}

function previewSelection(payload: unknown) {
  const value = payload as { selectedItemIds?: unknown } | null;
  const ids = value?.selectedItemIds;
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).length !== 1 ||
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 25 ||
    !ids.every(isItemId)
  )
    throw new CoordinatorHttpInputError(
      "Select between one and 25 proposal items.",
    );
  const normalized = ids.map((id) => id.toLowerCase());
  if (new Set(normalized).size !== normalized.length)
    throw new CoordinatorHttpInputError("Select each proposal item once.");
  return normalized.sort();
}

export function createCoordinatorHttpHandlers(
  dependencies: CoordinatorHttpDependencies,
): CoordinatorHttpHandlers {
  return {
    async get(_request, runId) {
      const invalid = assertRunId(runId);
      if (invalid) return invalid;
      try {
        const review = await dependencies.read(runId);
        return review
          ? Response.json(reviewDto(review), { headers: noStoreHeaders() })
          : jsonError("Coordinator review not found.", 404);
      } catch (error) {
        return mapReadError(error);
      }
    },
    async accept(request, runId) {
      const invalid = assertRunId(runId);
      if (invalid) return invalid;
      const denied = rejectCrossOriginWrite(request);
      if (denied) return denied;
      try {
        const result = await dependencies.accept(
          acceptanceInput(await coordinatorPayload(request), runId),
        );
        return mutationResult(result);
      } catch (error) {
        return mapMutationError(error);
      }
    },
    async apply(request, runId) {
      const invalid = assertRunId(runId);
      if (invalid) return invalid;
      const denied = rejectCrossOriginWrite(request);
      if (denied) return denied;
      try {
        const result = await dependencies.apply(
          applyInput(await coordinatorPayload(request), runId),
        );
        return mutationResult(result);
      } catch (error) {
        return mapMutationError(error);
      }
    },
    async edit(request, runId) {
      const invalid = assertRunId(runId);
      if (invalid) return invalid;
      const denied = rejectCrossOriginWrite(request);
      if (denied) return denied;
      try {
        const result = await dependencies.edit(
          editInput(await coordinatorPayload(request), runId),
        );
        return mutationResult(result);
      } catch (error) {
        return mapMutationError(error);
      }
    },
    async preview(request, runId) {
      const invalid = assertRunId(runId);
      if (invalid) return invalid;
      const denied = rejectCrossOriginWrite(request);
      if (denied) return denied;
      try {
        const selected = previewSelection(await coordinatorPayload(request));
        const preview = await dependencies.preview(runId, selected);
        return Response.json(preview, {
          headers: noStoreHeaders(),
        });
      } catch (error) {
        return mapMutationError(error);
      }
    },
  };
}

async function assertMovementSchemaInternal(tx: Tx, requireLedger: boolean) {
  if (requireLedger) {
    const [ledger] = await tx`
      SELECT count(*)::int AS count
      FROM schema_migrations
      WHERE id IN ('0033_m17_coordinator_schema', '0034_m17_coordinator_apply_receipts')
    `;
    if (Number(ledger?.count) !== 2) throw new MovementSchemaUnavailable();
  }
  const [tables] = await tx`
    SELECT
      to_regclass('public.assistant_requests') AS assistant_requests,
      to_regclass('public.agent_runs') AS agent_runs,
      to_regclass('public.run_events') AS run_events,
      to_regclass('public.run_artifacts') AS run_artifacts
  `;
  if (!tables || Object.values(tables).some((value) => value === null))
    throw new MovementSchemaUnavailable();
  const constraints = await tx`
    SELECT constraint_name
    FROM information_schema.table_constraints
    WHERE table_schema='public'
      AND constraint_name IN (
        'assistant_requests_kind_check',
        'assistant_requests_destination_kind_check',
        'assistant_requests_movement_scope_check',
        'agent_runs_run_kind_check',
        'agent_runs_kind_target_check',
        'agent_runs_assistant_kind_fk',
        'agent_runs_assistant_adapter_check'
      )
  `;
  if (new Set(constraints.map((row) => String(row.constraint_name))).size !== 7)
    throw new MovementSchemaUnavailable();
  const triggers = await tx`
    SELECT tgname
    FROM pg_trigger
    WHERE NOT tgisinternal
      AND tgenabled IN ('O','A')
      AND tgrelid='public.run_events'::regclass
      AND tgname = 'm17_coordinator_acceptance_event_guard'
  `;
  const runTriggers = await tx`
    SELECT tgname
    FROM pg_trigger
    WHERE NOT tgisinternal
      AND tgenabled IN ('O','A')
      AND tgrelid='public.agent_runs'::regclass
      AND tgname = 'm17_coordinator_accepted_run_guard'
  `;
  if (triggers.length !== 1 || runTriggers.length !== 1)
    throw new MovementSchemaUnavailable();
}

/** Verify the released Movement contract before live admission or execution. */
export async function assertMovementSchema(tx: Tx) {
  await assertMovementSchemaInternal(tx, true);
}

async function assertHeldCoordinatorSchema(tx: Tx) {
  const marker = process.env.MOMENTUM_COORDINATOR_SCHEMA_MARKER;
  if (
    !movementLiveEnabled() &&
    (process.env.MOMENTUM_ENABLE_COORDINATOR_HTTP !== "1" ||
      !coordinatorSchemaMarkerAccepted(marker))
  )
    throw new CoordinatorHttpUnavailable();

  await assertMovementSchemaInternal(
    tx,
    movementLiveEnabled() || marker === COORDINATOR_HTTP_RELEASED_SCHEMA_MARKER,
  );

  const [tables] = await tx`
    SELECT
      to_regclass('public.assistant_requests') AS assistant_requests,
      to_regclass('public.agent_runs') AS agent_runs,
      to_regclass('public.run_events') AS run_events,
      to_regclass('public.run_artifacts') AS run_artifacts,
      to_regclass('public.coordinator_apply_receipts') AS coordinator_apply_receipts,
      to_regclass('public.coordinator_apply_results') AS coordinator_apply_results
  `;
  if (!tables || Object.values(tables).some((value) => value === null))
    throw new CoordinatorHttpUnavailable();

  const constraints = await tx`
    SELECT constraint_name
    FROM information_schema.table_constraints
    WHERE table_schema='public'
      AND constraint_name IN (
        'assistant_requests_coordinator_scope_check',
        'agent_runs_coordinator_shape_check',
        'agent_runs_coordinator_scope_check',
        'agent_runs_assistant_kind_fk',
        'assistant_requests_destination_kind_check',
        'assistant_requests_movement_scope_check',
        'agent_runs_assistant_adapter_check',
        'coordinator_apply_results_owner_run_kind_fk',
        'coordinator_apply_results_owner_run_unique'
      )
  `;
  if (new Set(constraints.map((row) => String(row.constraint_name))).size !== 9)
    throw new CoordinatorHttpUnavailable();

  const triggers = await tx`
    SELECT tgname
    FROM pg_trigger
    WHERE NOT tgisinternal
      AND tgenabled IN ('O','A')
      AND tgrelid='public.coordinator_apply_results'::regclass
      AND tgname IN ('coordinator_apply_results_no_update','coordinator_apply_results_no_delete')
  `;
  if (new Set(triggers.map((row) => String(row.tgname))).size !== 2)
    throw new CoordinatorHttpUnavailable();
}

function assertCoordinatorHttpConfigured() {
  if (movementLiveEnabled()) return;
  if (
    process.env.MOMENTUM_ENABLE_COORDINATOR_HTTP !== "1" ||
    !coordinatorSchemaMarkerAccepted(
      process.env.MOMENTUM_COORDINATOR_SCHEMA_MARKER,
    )
  )
    throw new CoordinatorHttpUnavailable();
}

export async function readCoordinatorHttpReview(runId: string) {
  assertCoordinatorHttpConfigured();
  const { getDb } = await import("./db/client");
  const { readCoordinatorOwnerReviewInTransaction } =
    await import("./db/coordinator-read");
  const { readCoordinatorApplyResult } = await import("./db/coordinator-apply");
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    await assertHeldCoordinatorSchema(tx);
    const review = await readCoordinatorOwnerReviewInTransaction(tx, runId);
    if (!review) return null;
    const applyResult = await readCoordinatorApplyResult(tx, runId);
    return applyResult ? { ...review, applyResult } : review;
  });
}

export async function acceptCoordinatorHttp(input: CoordinatorAcceptanceInput) {
  assertCoordinatorHttpConfigured();
  const { getDb } = await import("./db/client");
  const { acceptCoordinatorInTransaction } =
    await import("./db/coordinator-acceptance");
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read", async (tx) => {
    await assertHeldCoordinatorSchema(tx);
    return acceptCoordinatorInTransaction(tx, input);
  });
}

export async function applyCoordinatorHttp(input: {
  requestId: string;
  runId: string;
}) {
  assertCoordinatorHttpConfigured();
  const { getDb } = await import("./db/client");
  const { applyCoordinatorInTransaction } =
    await import("./db/coordinator-apply");
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read", async (tx) => {
    await assertHeldCoordinatorSchema(tx);
    return applyCoordinatorInTransaction(tx, input);
  });
}

export async function editCoordinatorHttp(input: CoordinatorEditInput) {
  assertCoordinatorHttpConfigured();
  const { getDb } = await import("./db/client");
  const { editCoordinatorInTransaction } =
    await import("./db/coordinator-edit");
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read", async (tx) => {
    await assertHeldCoordinatorSchema(tx);
    return editCoordinatorInTransaction(tx, input);
  });
}

export async function previewCoordinatorHttp(
  runId: string,
  selectedItemIds: string[],
) {
  assertCoordinatorHttpConfigured();
  const { getDb } = await import("./db/client");
  const { readCoordinatorOwnerReviewInTransaction } =
    await import("./db/coordinator-read");
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    await assertHeldCoordinatorSchema(tx);
    const review = await readCoordinatorOwnerReviewInTransaction(tx, runId);
    if (!review) throw new WorkspaceError("Coordinator review not found.", 404);
    if (
      review.run.status !== "completed" ||
      review.run.reviewState !== "pending"
    )
      throw new WorkspaceError(
        "The coordinator review is no longer pending.",
        409,
      );
    const { proposal, proposalVersion } = review.proposal;
    const edits = new Map(
      [
        ...proposal.projectEdits,
        ...proposal.questEdits,
        ...proposal.prerequisiteEdits,
      ].map((edit) => [edit.itemId, edit] as const),
    );
    const selected = new Set(selectedItemIds);
    for (const id of selected) {
      const edit = edits.get(id);
      if (!edit)
        throw new WorkspaceError("A selected proposal item is stale.", 409);
      const payload = edit.payload as Record<string, unknown>;
      for (const ref of [
        "projectId",
        "questId",
        "prerequisiteQuestId",
        "parentQuestId",
        "milestoneId",
      ]) {
        const target = payload[ref];
        if (
          typeof target === "string" &&
          edits.has(target) &&
          !selected.has(target)
        )
          throw new WorkspaceError(
            "Also select its required project or quest.",
            409,
          );
      }
    }
    const scope = review.request.scope as {
      kind?: string;
      guideSources?: MovementSourceRef[];
      movement?: { target: ReviewedMovementTarget | null };
    };
    if (scope.kind === "assistant_coordinator") {
      const checked = await readMovementSources(tx, scope.guideSources ?? []);
      const target = scope.movement?.target;
      const current = await readMovementTarget(tx, target ?? null);
      if (
        checked.unresolved.length ||
        (target?.kind === "existing_project" &&
          (current?.kind !== "existing_project" ||
            target.version !== current.version))
      )
        throw new WorkspaceError(
          "The reviewed sources or target have changed.",
          409,
        );
    }
    return {
      runId,
      runVersion: review.run.version,
      proposalVersion,
      immutableArtifactChecksum: review.artifact.checksum,
      selectionFingerprint: coordinatorProposalSelectionFingerprint(
        runId,
        proposalVersion,
        review.artifact.checksum,
        proposal,
        scope.kind === "assistant_coordinator" ? selectedItemIds : undefined,
      ),
      selectedItemIds,
      proposal: {
        ...proposal,
        projectEdits: proposal.projectEdits.filter((item) =>
          selected.has(item.itemId),
        ),
        questEdits: proposal.questEdits.filter((item) =>
          selected.has(item.itemId),
        ),
        prerequisiteEdits: proposal.prerequisiteEdits.filter((item) =>
          selected.has(item.itemId),
        ),
      },
    };
  });
}

export const coordinatorHttpHandlers = createCoordinatorHttpHandlers({
  read: readCoordinatorHttpReview,
  accept: acceptCoordinatorHttp,
  apply: applyCoordinatorHttp,
  edit: editCoordinatorHttp,
  preview: previewCoordinatorHttp,
});
