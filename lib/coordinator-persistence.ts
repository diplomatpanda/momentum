import { createHash } from "node:crypto";
import { canonicalJson } from "../scripts/m20-canonical-json.mjs";
import {
  COORDINATOR_CONTRACT_VERSION,
  coordinatorProposalChecksum,
  validateCoordinatorProposal,
  type CoordinatorProposal,
  type CoordinatorSourceRef,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "./coordinator-codec.ts";
import {
  rebuildCoordinatorSelection,
  type CoordinatorPreflight,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "./db/coordinator-preflight.ts";

export const COORDINATOR_REQUEST_DOMAIN =
  "momentum:m17-coordinator-request:v1\0";
export const COORDINATOR_RUN_KIND = "assistant_coordinator" as const;
export const COORDINATOR_REQUEST_KIND = "coordinator" as const;
export const COORDINATOR_DESTINATION = "mock" as const;
export const COORDINATOR_DESTINATIONS = ["mock", "opencode"] as const;
export type CoordinatorDestination = (typeof COORDINATOR_DESTINATIONS)[number];
export const COORDINATOR_FIXTURE_REVISION = "m17-coordinator-fixture-v1";

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;

export type CoordinatorPersistenceScope = {
  goal: string;
  sourceRefs: CoordinatorSourceRef[];
  proposalVersion: number;
  immutableArtifactChecksum: string;
  selectionFingerprint: string;
  fixtureRevision: string;
  destination: CoordinatorDestination;
};

export type CoordinatorRunScope = CoordinatorPersistenceScope & {
  kind: typeof COORDINATOR_RUN_KIND;
};

export type CoordinatorPersistenceEvent =
  | {
      sequence: 1;
      type: "queued";
      requestId: string;
      payload: {
        assistantRequestId: string;
        destination: CoordinatorDestination;
        kind: typeof COORDINATOR_RUN_KIND;
      };
    }
  | {
      sequence: 2;
      type: "assistant_completed";
      payload: {
        assistantRequestId: string;
        kind: typeof COORDINATOR_RUN_KIND;
        immutableArtifactChecksum: string;
        selectionFingerprint: string;
        proposalVersion: number;
      };
    };

export type CoordinatorPersistenceRecipe = {
  request: {
    id: string;
    requestId: string;
    kind: typeof COORDINATOR_REQUEST_KIND;
    question: string;
    scope: CoordinatorPersistenceScope;
    fingerprint: string;
    destination: CoordinatorDestination;
  };
  run: {
    id: string;
    requestId: string;
    assistantRequestId: string;
    runKind: typeof COORDINATOR_RUN_KIND;
    scope: CoordinatorRunScope;
    scenario: "draft";
    adapterId: CoordinatorDestination | "opencode-go";
    questId: null;
    contentItemId: null;
    status: string;
    reviewState: string | null;
    version: number;
  };
  artifact: { body: string; checksum: string };
  events: [CoordinatorPersistenceEvent, CoordinatorPersistenceEvent];
};

// The base persistence contract stores the normalized selection fingerprint,
// not a new descriptor column. A future typed review/apply event must persist
// the normalized selection items if a reader needs to recompute that
// fingerprint; without such a descriptor, a reader may only cross-check the
// stored fingerprint and must not claim to have rebuilt it.

export type CoordinatorPersistenceInput = {
  assistantRequestId: string;
  requestId: string;
  attemptRequestId: string;
  question: string;
  fixtureRevision?: string;
  preflight: CoordinatorPreflight;
  destination?: CoordinatorDestination;
};

export type CoordinatorPersistenceErrorReason =
  "invalid" | "request_conflict" | "integrity";

export class CoordinatorPersistenceError extends Error {
  readonly reason: CoordinatorPersistenceErrorReason;

  constructor(
    message: string,
    reason: CoordinatorPersistenceErrorReason = "invalid",
  ) {
    super(message);
    this.name = "CoordinatorPersistenceError";
    this.reason = reason;
  }
}

function fail(
  reason: CoordinatorPersistenceErrorReason,
  message: string,
): never {
  throw new CoordinatorPersistenceError(message, reason);
}

function exactKeys(
  value: unknown,
  keys: readonly string[],
  path: string,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("invalid", `${path} must be an object`);
  const record = value as Record<string, unknown>;
  const expected = new Set(keys);
  for (const key of Object.keys(record))
    if (!expected.has(key)) fail("invalid", `${path}.${key} is unsupported`);
  for (const key of keys)
    if (!Object.prototype.hasOwnProperty.call(record, key))
      fail("invalid", `${path}.${key} is required`);
  return record;
}

function uuid(value: unknown, path: string): string {
  if (typeof value !== "string" || !UUID_V4.test(value))
    fail("invalid", `${path} must be a UUID-v4`);
  return value.toLowerCase();
}

function checksum(value: unknown, path: string): string {
  if (typeof value !== "string" || !SHA256.test(value))
    fail("invalid", `${path} must be a lowercase SHA-256 checksum`);
  return value;
}

function positive(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1)
    fail("invalid", `${path} must be a positive safe integer`);
  return Number(value);
}

function text(value: unknown, path: string, max: number): string {
  if (typeof value !== "string" || value.length < 1 || value.length > max)
    fail("invalid", `${path} is outside its bound`);
  return value;
}

function sha256(value: string): string {
  return createHash("sha256").update(Buffer.from(value, "utf8")).digest("hex");
}

function codeUnitCompare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedSourceRefs(refs: CoordinatorSourceRef[]) {
  return [...refs].sort((a, b) =>
    codeUnitCompare(`${a.kind}:${a.id}`, `${b.kind}:${b.id}`),
  );
}

function requestIdentity(scope: CoordinatorPersistenceScope) {
  return {
    contractVersion: COORDINATOR_CONTRACT_VERSION,
    goal: scope.goal,
    sourceRefs: scope.sourceRefs,
    proposalVersion: scope.proposalVersion,
    immutableArtifactChecksum: scope.immutableArtifactChecksum,
    selectionFingerprint: scope.selectionFingerprint,
    fixtureRevision: scope.fixtureRevision,
    destination: scope.destination,
  };
}

export function coordinatorRequestFingerprint(
  scope: CoordinatorPersistenceScope,
): string {
  return sha256(
    COORDINATOR_REQUEST_DOMAIN + canonicalJson(requestIdentity(scope)),
  );
}

function sourceRefsMatch(
  proposal: CoordinatorProposal,
  preflight: CoordinatorPreflight,
): CoordinatorSourceRef[] {
  const proposalRefs = sortedSourceRefs(proposal.sourceRefs);
  const checkedRefs = sortedSourceRefs(preflight.sources.map(({ ref }) => ref));
  if (canonicalJson(proposalRefs) !== canonicalJson(checkedRefs))
    fail(
      "integrity",
      "The checked source scope does not match the proposal source scope.",
    );
  return proposalRefs;
}

function artifactFor(proposal: CoordinatorProposal) {
  const body = canonicalJson(proposal);
  const checksumValue = sha256(body);
  if (checksumValue !== coordinatorProposalChecksum(proposal))
    fail("integrity", "The coordinator artifact checksum is not canonical.");
  return { body, checksum: checksumValue };
}

function validateScope(
  scope: CoordinatorPersistenceScope,
): CoordinatorPersistenceScope {
  const value = scope as unknown as Record<string, unknown>;
  exactKeys(
    value,
    [
      "goal",
      "sourceRefs",
      "proposalVersion",
      "immutableArtifactChecksum",
      "selectionFingerprint",
      "fixtureRevision",
      "destination",
    ],
    "scope",
  );
  text(value.goal, "scope.goal", 2_000);
  if (!Array.isArray(value.sourceRefs) || value.sourceRefs.length > 5)
    fail("invalid", "scope.sourceRefs is outside its bound");
  const refs = value.sourceRefs.map((ref, index) => {
    try {
      return validateCoordinatorProposal({
        contractVersion: 1,
        kind: "assistant_coordinator_proposal",
        goal: "scope validation",
        sourceRefs: [ref],
        projectEdits: [],
        questEdits: [],
        prerequisiteEdits: [],
        recommendations: { assignments: [], equipment: [] },
      }).sourceRefs[0];
    } catch {
      fail("invalid", `scope.sourceRefs[${index}] is invalid`);
    }
  });
  if (canonicalJson(refs) !== canonicalJson(sortedSourceRefs(refs)))
    fail("invalid", "scope.sourceRefs must use canonical order");
  positive(value.proposalVersion, "scope.proposalVersion");
  checksum(value.immutableArtifactChecksum, "scope.immutableArtifactChecksum");
  checksum(value.selectionFingerprint, "scope.selectionFingerprint");
  text(value.fixtureRevision, "scope.fixtureRevision", 200);
  if (value.fixtureRevision !== COORDINATOR_FIXTURE_REVISION)
    fail("invalid", "scope.fixtureRevision is not registered");
  if (
    !COORDINATOR_DESTINATIONS.includes(
      value.destination as CoordinatorDestination,
    )
  )
    fail("invalid", "scope.destination is unsupported");
  return {
    ...scope,
    sourceRefs: refs,
  };
}

function validateRunScope(scope: CoordinatorRunScope): CoordinatorRunScope {
  const value = exactKeys(
    scope,
    [
      "kind",
      "goal",
      "sourceRefs",
      "proposalVersion",
      "immutableArtifactChecksum",
      "selectionFingerprint",
      "fixtureRevision",
      "destination",
    ],
    "run.scope",
  );
  if (value.kind !== COORDINATOR_RUN_KIND)
    fail("invalid", "run.scope.kind is unsupported");
  const base = { ...value };
  delete base.kind;
  const normalized = validateScope(base as CoordinatorPersistenceScope);
  return { kind: COORDINATOR_RUN_KIND, ...normalized };
}

function validateArtifact(
  artifact: CoordinatorPersistenceRecipe["artifact"],
  scope: CoordinatorPersistenceScope,
) {
  const value = artifact as unknown as Record<string, unknown>;
  exactKeys(value, ["body", "checksum"], "artifact");
  const body = text(value.body, "artifact.body", 1_000_000);
  const artifactChecksum = checksum(value.checksum, "artifact.checksum");
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    fail("integrity", "artifact.body is not JSON");
  }
  let proposal: CoordinatorProposal;
  try {
    proposal = validateCoordinatorProposal(parsed);
  } catch {
    fail("integrity", "artifact.body contains an invalid proposal");
  }
  if (canonicalJson(proposal) !== body)
    fail("integrity", "artifact.body is not canonical M20 JSON");
  if (sha256(body) !== artifactChecksum)
    fail("integrity", "artifact.body checksum does not match");
  if (artifactChecksum !== scope.immutableArtifactChecksum)
    fail("integrity", "artifact checksum does not match scope");
  if (proposal.goal !== scope.goal)
    fail("integrity", "artifact goal does not match scope");
  if (canonicalJson(proposal.sourceRefs) !== canonicalJson(scope.sourceRefs))
    fail("integrity", "artifact source scope does not match");
  return proposal;
}

function validateEvents(
  events: CoordinatorPersistenceRecipe["events"],
  request: CoordinatorPersistenceRecipe["request"],
  run: CoordinatorPersistenceRecipe["run"],
) {
  if (!Array.isArray(events) || events.length !== 2)
    fail("invalid", "events must contain exactly the two base events");
  const queued = events[0] as Record<string, unknown>;
  exactKeys(queued, ["sequence", "type", "requestId", "payload"], "events[0]");
  if (queued.sequence !== 1 || queued.type !== "queued")
    fail("invalid", "events[0] is not the queued base event");
  if (queued.requestId !== run.requestId)
    fail("integrity", "queued event request ID does not match run");
  const queuedPayload = queued.payload as Record<string, unknown>;
  exactKeys(
    queuedPayload,
    ["assistantRequestId", "destination", "kind"],
    "events[0].payload",
  );
  if (
    queuedPayload.assistantRequestId !== request.id ||
    !COORDINATOR_DESTINATIONS.includes(
      queuedPayload.destination as CoordinatorDestination,
    ) ||
    queuedPayload.kind !== COORDINATOR_RUN_KIND
  )
    fail("integrity", "queued event payload does not match request");

  const completed = events[1] as Record<string, unknown>;
  exactKeys(completed, ["sequence", "type", "payload"], "events[1]");
  if (completed.sequence !== 2 || completed.type !== "assistant_completed")
    fail("invalid", "events[1] is not the completed base event");
  const completedPayload = completed.payload as Record<string, unknown>;
  exactKeys(
    completedPayload,
    [
      "assistantRequestId",
      "kind",
      "immutableArtifactChecksum",
      "selectionFingerprint",
      "proposalVersion",
    ],
    "events[1].payload",
  );
  if (
    completedPayload.assistantRequestId !== request.id ||
    completedPayload.kind !== COORDINATOR_RUN_KIND ||
    completedPayload.immutableArtifactChecksum !==
      request.scope.immutableArtifactChecksum ||
    completedPayload.selectionFingerprint !==
      request.scope.selectionFingerprint ||
    completedPayload.proposalVersion !== request.scope.proposalVersion
  )
    fail("integrity", "completed event payload does not match scope");
}

export function validateCoordinatorPersistenceRecipe(
  recipe: CoordinatorPersistenceRecipe,
): CoordinatorPersistenceRecipe {
  exactKeys(recipe, ["request", "run", "artifact", "events"], "recipe");
  const request = exactKeys(
    recipe.request,
    [
      "id",
      "requestId",
      "kind",
      "question",
      "scope",
      "fingerprint",
      "destination",
    ],
    "request",
  );
  const requestId = uuid(request.id, "request.id");
  const logicalRequestId = uuid(request.requestId, "request.requestId");
  if (request.kind !== COORDINATOR_REQUEST_KIND)
    fail("invalid", "request.kind is unsupported");
  if (
    !COORDINATOR_DESTINATIONS.includes(
      request.destination as CoordinatorDestination,
    )
  )
    fail("invalid", "request.destination is unsupported");
  const scope = validateScope(request.scope as CoordinatorPersistenceScope);
  const question = text(request.question, "request.question", 2_000);
  if (question !== scope.goal)
    fail("integrity", "request question does not match scope goal");
  const requestFingerprint = checksum(
    request.fingerprint,
    "request.fingerprint",
  );
  if (requestFingerprint !== coordinatorRequestFingerprint(scope))
    fail("integrity", "request fingerprint does not match scope");

  const run = exactKeys(
    recipe.run,
    [
      "id",
      "requestId",
      "assistantRequestId",
      "runKind",
      "scope",
      "scenario",
      "adapterId",
      "questId",
      "contentItemId",
      "status",
      "reviewState",
      "version",
    ],
    "run",
  );
  const runId = uuid(run.id, "run.id");
  const attemptRequestId = uuid(run.requestId, "run.requestId");
  const runScope = validateRunScope(run.scope as CoordinatorRunScope);
  if (
    run.assistantRequestId !== requestId ||
    run.runKind !== COORDINATOR_RUN_KIND ||
    run.scenario !== "draft" ||
    !(
      (request.destination === "mock" && run.adapterId === "mock") ||
      (request.destination === "opencode" &&
        (run.adapterId === "opencode" || run.adapterId === "opencode-go"))
    ) ||
    run.questId !== null ||
    run.contentItemId !== null ||
    run.status !== "completed" ||
    run.reviewState !== "pending" ||
    run.version !== 2
  )
    fail("invalid", "run is not the bounded completed coordinator run");
  const expectedRunScope = { ...scope, kind: COORDINATOR_RUN_KIND };
  if (canonicalJson(runScope) !== canonicalJson(expectedRunScope))
    fail("integrity", "request and run scopes differ");
  const artifact = recipe.artifact;
  validateArtifact(artifact, scope);
  validateEvents(recipe.events, recipe.request, recipe.run);
  const queuedEvent = recipe.events[0];
  if (
    queuedEvent.type !== "queued" ||
    queuedEvent.requestId !== attemptRequestId
  )
    fail("integrity", "queued event does not match attempt request ID");
  return {
    ...recipe,
    request: {
      ...recipe.request,
      id: requestId,
      requestId: logicalRequestId,
      scope,
      fingerprint: requestFingerprint,
    },
    run: {
      ...recipe.run,
      id: runId,
      requestId: attemptRequestId,
      assistantRequestId: requestId,
      scope: runScope,
    },
  };
}

export function buildCoordinatorPersistenceRecipe(
  input: CoordinatorPersistenceInput,
): CoordinatorPersistenceRecipe {
  const assistantRequestId = uuid(
    input.assistantRequestId,
    "assistantRequestId",
  );
  const requestId = uuid(input.requestId, "requestId");
  const attemptRequestId = uuid(input.attemptRequestId, "attemptRequestId");
  if (typeof input.question !== "string")
    fail("invalid", "question must be a string");
  const question = text(input.question.trim(), "question", 2_000);
  const fixtureRevision = input.fixtureRevision ?? COORDINATOR_FIXTURE_REVISION;
  if (fixtureRevision !== COORDINATOR_FIXTURE_REVISION)
    fail("invalid", "fixtureRevision is not registered");
  const proposal = validateCoordinatorProposal(input.preflight.proposal);
  if (proposal.goal !== question)
    fail("invalid", "question must equal the trimmed proposal goal");
  const destination = input.destination ?? input.preflight.destination.id;
  if (!COORDINATOR_DESTINATIONS.includes(destination))
    fail("invalid", "destination is unsupported");
  if (!input.preflight.destination.available)
    fail("invalid", "preflight destination is unavailable");
  const artifact = artifactFor(proposal);
  if (artifact.checksum !== input.preflight.immutableArtifactChecksum)
    fail("integrity", "preflight artifact checksum does not match proposal");
  const rebuilt = rebuildCoordinatorSelection(
    proposal,
    {
      runId: input.preflight.runId,
      proposalVersion: input.preflight.proposalVersion,
      immutableArtifactChecksum: artifact.checksum,
      proposal,
      selection: input.preflight.selection,
      selectionFingerprint: input.preflight.selectionFingerprint,
    },
    artifact.checksum,
  );
  if (rebuilt.fingerprint !== input.preflight.selectionFingerprint)
    fail("integrity", "preflight selection fingerprint changed");
  const sourceRefs = sourceRefsMatch(proposal, input.preflight);
  const scope: CoordinatorPersistenceScope = {
    goal: question,
    sourceRefs,
    proposalVersion: input.preflight.proposalVersion,
    immutableArtifactChecksum: artifact.checksum,
    selectionFingerprint: rebuilt.fingerprint,
    fixtureRevision: text(fixtureRevision, "fixtureRevision", 200),
    destination,
  };
  const requestFingerprint = coordinatorRequestFingerprint(scope);
  const recipe: CoordinatorPersistenceRecipe = {
    request: {
      id: assistantRequestId,
      requestId,
      kind: COORDINATOR_REQUEST_KIND,
      question,
      scope,
      fingerprint: requestFingerprint,
      destination,
    },
    run: {
      id: input.preflight.runId,
      requestId: attemptRequestId,
      assistantRequestId,
      runKind: COORDINATOR_RUN_KIND,
      scope: { kind: COORDINATOR_RUN_KIND, ...scope },
      scenario: "draft",
      adapterId: destination,
      questId: null,
      contentItemId: null,
      status: "completed",
      reviewState: "pending",
      version: 2,
    },
    artifact,
    events: [
      {
        sequence: 1,
        type: "queued",
        requestId: attemptRequestId,
        payload: {
          assistantRequestId,
          destination,
          kind: COORDINATOR_RUN_KIND,
        },
      },
      {
        sequence: 2,
        type: "assistant_completed",
        payload: {
          assistantRequestId,
          kind: COORDINATOR_RUN_KIND,
          immutableArtifactChecksum: artifact.checksum,
          selectionFingerprint: rebuilt.fingerprint,
          proposalVersion: input.preflight.proposalVersion,
        },
      },
    ],
  };
  return validateCoordinatorPersistenceRecipe(recipe);
}

export function compareCoordinatorReplay(
  existing: CoordinatorPersistenceRecipe,
  candidate: CoordinatorPersistenceRecipe,
): { kind: "replay"; recipe: CoordinatorPersistenceRecipe } {
  const saved = validateCoordinatorPersistenceRecipe(existing);
  const requested = validateCoordinatorPersistenceRecipe(candidate);
  if (saved.request.requestId !== requested.request.requestId)
    fail(
      "request_conflict",
      "request ID belongs to a different coordinator request",
    );
  if (saved.run.requestId !== requested.run.requestId)
    fail(
      "request_conflict",
      "attempt request ID belongs to a different coordinator request",
    );
  const savedIdentity = canonicalJson({
    requestId: saved.request.requestId,
    goal: saved.request.question,
    scope: saved.request.scope,
    fingerprint: saved.request.fingerprint,
    artifactChecksum: saved.artifact.checksum,
    selectionFingerprint: saved.request.scope.selectionFingerprint,
    proposalVersion: saved.request.scope.proposalVersion,
  });
  const requestedIdentity = canonicalJson({
    requestId: requested.request.requestId,
    goal: requested.request.question,
    scope: requested.request.scope,
    fingerprint: requested.request.fingerprint,
    artifactChecksum: requested.artifact.checksum,
    selectionFingerprint: requested.request.scope.selectionFingerprint,
    proposalVersion: requested.request.scope.proposalVersion,
  });
  if (savedIdentity !== requestedIdentity)
    fail("request_conflict", "coordinator request replay does not match");
  return { kind: "replay", recipe: saved };
}
