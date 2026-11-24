import { createHash } from "node:crypto";
import { canonicalJson } from "../scripts/m20-canonical-json.mjs";

// Public TypeScript boundary for the canonicalization shared with M20.
export { canonicalJson } from "../scripts/m20-canonical-json.mjs";

export const COORDINATOR_CONTRACT_VERSION = 1 as const;
export const COORDINATOR_PROPOSAL_KIND =
  "assistant_coordinator_proposal" as const;
export const COORDINATOR_SELECTION_DOMAIN =
  "momentum:m17-coordinator-selection:v1\0";

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
const PROJECT_STATES = [
  "idea",
  "exploring",
  "active",
  "paused",
  "done",
  "archived",
] as const;
const QUEST_STATUSES = ["ready", "in_progress", "review", "done"] as const;

export type CoordinatorSourceKind = "library" | "project_checkpoint" | "quest";

export type CoordinatorSourceRef = {
  kind: CoordinatorSourceKind;
  id: string;
  version: number;
  checksum: string;
};

export type CoordinatorProjectPayload = {
  name?: string;
  description?: string;
  state?: (typeof PROJECT_STATES)[number];
  action?: "restore" | "resume";
  checkpoint?: { lastDecision: string; nextAction: string };
};

export type CoordinatorMilestonePayload = {
  projectId: string;
  title?: string;
  completed?: boolean;
};

export type CoordinatorQuestPayload = {
  projectId?: string | null;
  title?: string;
  notes?: string;
  estimateMinutes?: number | null;
  status?: (typeof QUEST_STATUSES)[number];
  blockedReason?: string | null;
  parentQuestId?: string | null;
  milestoneId?: string | null;
};

export type CoordinatorPrerequisitePayload = {
  projectId: string;
  questId: string;
  prerequisiteQuestId: string;
  action: "add" | "remove";
};

export type CoordinatorEdit = {
  itemId: string;
  targetId: string | null;
  expectedVersion: number | null;
  kind: "project" | "milestone" | "quest" | "prerequisite";
  payload:
    | CoordinatorProjectPayload
    | CoordinatorMilestonePayload
    | CoordinatorQuestPayload
    | CoordinatorPrerequisitePayload;
};

export type CoordinatorRecommendation = {
  questId: string;
  agentId: string;
  reason?: string;
};

export type CoordinatorEquipmentRecommendation = {
  agentId: string;
  capabilityId: string;
  reason?: string;
};

export type CoordinatorProposal = {
  contractVersion: 1;
  kind: typeof COORDINATOR_PROPOSAL_KIND;
  goal: string;
  sourceRefs: CoordinatorSourceRef[];
  projectEdits: CoordinatorEdit[];
  questEdits: CoordinatorEdit[];
  prerequisiteEdits: CoordinatorEdit[];
  recommendations: {
    assignments: CoordinatorRecommendation[];
    equipment: CoordinatorEquipmentRecommendation[];
  };
};

export type CoordinatorSelectionItem = {
  itemId: string;
  kind: CoordinatorEdit["kind"];
  targetId: string | null;
  expectedVersion: number | null;
  payloadChecksum: string;
};

export type CoordinatorSelectionDescriptor = {
  runId: string;
  proposalVersion: number;
  immutableArtifactChecksum: string;
  items: CoordinatorSelectionItem[];
};

export class CoordinatorCodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoordinatorCodecError";
  }
}

function fail(path: string, message: string): never {
  throw new CoordinatorCodecError(`${path}: ${message}`);
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(path, "must be an object");
  return value as Record<string, unknown>;
}

function rejectUndefined(value: Record<string, unknown>, path: string) {
  for (const [key, entry] of Object.entries(value))
    if (entry === undefined) fail(`${path}.${key}`, "undefined is not allowed");
}

function exactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  path: string,
) {
  rejectUndefined(value, path);
  const allowed = new Set(keys);
  for (const key of Object.keys(value))
    if (!allowed.has(key)) fail(`${path}.${key}`, "unsupported field");
}

function required<T>(
  value: Record<string, unknown>,
  key: string,
  path: string,
): T {
  if (!Object.prototype.hasOwnProperty.call(value, key))
    fail(`${path}.${key}`, "is required");
  return value[key] as T;
}

function uuid(value: unknown, path: string): string {
  if (typeof value !== "string" || !UUID_V4.test(value))
    fail(path, "must be a UUID-v4");
  return value.toLowerCase();
}

function nullableUuid(value: unknown, path: string): string | null {
  return value === null ? null : uuid(value, path);
}

function positiveVersion(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1)
    fail(path, "must be a positive safe integer");
  return Number(value);
}

function text(
  value: unknown,
  path: string,
  max: number,
  options: { trim?: boolean; nonBlank?: boolean } = {},
): string {
  if (typeof value !== "string") fail(path, "must be a string");
  if (value.length > max) fail(path, `must be at most ${max} characters`);
  if (options.nonBlank && !value.trim()) fail(path, "must not be blank");
  // A proposal is data, not a provider or filesystem instruction. Keep this
  // check narrow so ordinary prose can still contain punctuation and URLs.
  if (/^(?:[\\/]|[a-zA-Z]:[\\/]|\\\\|\.{1,2}[\\/]|~[\\/])/.test(value))
    fail(path, "path-like values are not allowed");
  return options.trim ? value.trim() : value;
}

function checksum(value: unknown, path: string): string {
  if (typeof value !== "string" || !SHA256.test(value))
    fail(path, "must be a SHA-256 checksum");
  return value.toLowerCase();
}

function detectCycles(
  value: unknown,
  path: string,
  active = new WeakSet<object>(),
) {
  if (!value || typeof value !== "object") return;
  const record = value as object;
  if (active.has(record)) fail(path, "cyclic data is not allowed");
  active.add(record);
  if (Array.isArray(value))
    value.forEach((entry, index) =>
      detectCycles(entry, `${path}[${index}]`, active),
    );
  else
    Object.entries(value).forEach(([key, entry]) =>
      detectCycles(entry, `${path}.${key}`, active),
    );
  active.delete(record);
}

function sourceRef(value: unknown, index: number): CoordinatorSourceRef {
  const path = `sourceRefs[${index}]`;
  const input = object(value, path);
  exactKeys(input, ["kind", "id", "version", "checksum"], path);
  const kind = required<unknown>(input, "kind", path);
  if (kind !== "library" && kind !== "project_checkpoint" && kind !== "quest")
    fail(`${path}.kind`, "unsupported source kind");
  return {
    kind,
    id: uuid(required(input, "id", path), `${path}.id`),
    version: positiveVersion(
      required(input, "version", path),
      `${path}.version`,
    ),
    checksum: checksum(required(input, "checksum", path), `${path}.checksum`),
  };
}

function checkpoint(value: unknown, path: string) {
  const input = object(value, path);
  exactKeys(input, ["lastDecision", "nextAction"], path);
  const result = {
    lastDecision: text(
      required(input, "lastDecision", path),
      `${path}.lastDecision`,
      10_000,
    ),
    nextAction: text(
      required(input, "nextAction", path),
      `${path}.nextAction`,
      10_000,
    ),
  };
  if (!result.lastDecision.trim() && !result.nextAction.trim())
    fail(path, "at least one field must be non-blank");
  return result;
}

function projectPayload(
  value: unknown,
  path: string,
): CoordinatorProjectPayload {
  const input = object(value, path);
  exactKeys(
    input,
    ["name", "description", "state", "action", "checkpoint"],
    path,
  );
  const result: CoordinatorProjectPayload = {};
  if (input.name !== undefined)
    result.name = text(input.name, `${path}.name`, 200, {
      trim: true,
      nonBlank: true,
    });
  if (input.description !== undefined)
    result.description = text(input.description, `${path}.description`, 10_000);
  if (input.state !== undefined) {
    if (
      !PROJECT_STATES.includes(input.state as (typeof PROJECT_STATES)[number])
    )
      fail(`${path}.state`, "unsupported project state");
    result.state = input.state as (typeof PROJECT_STATES)[number];
  }
  if (input.action !== undefined) {
    if (input.action !== "restore" && input.action !== "resume")
      fail(`${path}.action`, "unsupported project action");
    result.action = input.action;
  }
  if (input.checkpoint !== undefined)
    result.checkpoint = checkpoint(input.checkpoint, `${path}.checkpoint`);
  if (result.checkpoint && Object.keys(result).length !== 1)
    fail(path, "checkpoint cannot be combined with other project fields");
  if (result.action && Object.keys(result).length !== 1)
    fail(path, "action cannot be combined with other project fields");
  if (Object.keys(result).length === 0)
    fail(path, "must contain a command field");
  return result;
}

function milestonePayload(
  value: unknown,
  path: string,
): CoordinatorMilestonePayload {
  const input = object(value, path);
  exactKeys(input, ["projectId", "title", "completed"], path);
  const result: CoordinatorMilestonePayload = {
    projectId: uuid(required(input, "projectId", path), `${path}.projectId`),
  };
  if (input.title !== undefined)
    result.title = text(input.title, `${path}.title`, 200, {
      trim: true,
      nonBlank: true,
    });
  if (input.completed !== undefined) {
    if (typeof input.completed !== "boolean")
      fail(`${path}.completed`, "must be boolean");
    result.completed = input.completed;
  }
  if (result.title === undefined && result.completed === undefined)
    fail(path, "must contain title or completed");
  return result;
}

function questPayload(value: unknown, path: string): CoordinatorQuestPayload {
  const input = object(value, path);
  exactKeys(
    input,
    [
      "projectId",
      "title",
      "notes",
      "estimateMinutes",
      "status",
      "blockedReason",
      "parentQuestId",
      "milestoneId",
    ],
    path,
  );
  const result: CoordinatorQuestPayload = {};
  if (input.projectId !== undefined)
    result.projectId = nullableUuid(input.projectId, `${path}.projectId`);
  if (input.title !== undefined)
    result.title = text(input.title, `${path}.title`, 200, {
      trim: true,
      nonBlank: true,
    });
  if (input.notes !== undefined)
    result.notes = text(input.notes, `${path}.notes`, 10_000);
  if (input.estimateMinutes !== undefined) {
    if (
      input.estimateMinutes !== null &&
      (!Number.isSafeInteger(input.estimateMinutes) ||
        Number(input.estimateMinutes) < 1 ||
        Number(input.estimateMinutes) > 2_147_483_647)
    )
      fail(
        `${path}.estimateMinutes`,
        "must be null or an integer from 1 through 2147483647",
      );
    result.estimateMinutes = input.estimateMinutes as number | null;
  }
  if (input.status !== undefined) {
    if (
      !QUEST_STATUSES.includes(input.status as (typeof QUEST_STATUSES)[number])
    )
      fail(`${path}.status`, "unsupported quest status");
    result.status = input.status as (typeof QUEST_STATUSES)[number];
  }
  if (input.blockedReason !== undefined) {
    if (input.blockedReason !== null)
      result.blockedReason = text(
        input.blockedReason,
        `${path}.blockedReason`,
        2_000,
        {
          trim: true,
        },
      );
    else result.blockedReason = null;
  }
  if (input.parentQuestId !== undefined)
    result.parentQuestId = nullableUuid(
      input.parentQuestId,
      `${path}.parentQuestId`,
    );
  if (input.milestoneId !== undefined)
    result.milestoneId = nullableUuid(input.milestoneId, `${path}.milestoneId`);
  if (Object.keys(result).length === 0)
    fail(path, "must contain a command field");
  if ((result.parentQuestId || result.milestoneId) && !result.projectId)
    fail(path, "parent and milestone references require a projectId");
  return result;
}

function prerequisitePayload(
  value: unknown,
  path: string,
): CoordinatorPrerequisitePayload {
  const input = object(value, path);
  exactKeys(
    input,
    ["projectId", "questId", "prerequisiteQuestId", "action"],
    path,
  );
  const result = {
    projectId: uuid(required(input, "projectId", path), `${path}.projectId`),
    questId: uuid(required(input, "questId", path), `${path}.questId`),
    prerequisiteQuestId: uuid(
      required(input, "prerequisiteQuestId", path),
      `${path}.prerequisiteQuestId`,
    ),
    action: required(input, "action", path),
  } as CoordinatorPrerequisitePayload;
  if (result.action !== "add" && result.action !== "remove")
    fail(`${path}.action`, "must be add or remove");
  if (result.questId === result.prerequisiteQuestId)
    fail(path, "a quest cannot be its own prerequisite");
  return result;
}

function edit(value: unknown, index: number, list: string): CoordinatorEdit {
  const path = `${list}[${index}]`;
  const input = object(value, path);
  exactKeys(
    input,
    ["itemId", "targetId", "expectedVersion", "kind", "payload"],
    path,
  );
  const itemId = uuid(required(input, "itemId", path), `${path}.itemId`);
  const targetId = nullableUuid(
    required(input, "targetId", path),
    `${path}.targetId`,
  );
  const expectedVersionValue = required(input, "expectedVersion", path);
  const expectedVersion =
    expectedVersionValue === null
      ? null
      : positiveVersion(expectedVersionValue, `${path}.expectedVersion`);
  if ((targetId === null) !== (expectedVersion === null))
    fail(
      path,
      "targetId and expectedVersion must both be null or both be present",
    );
  const kind =
    input.kind ??
    (list === "questEdits"
      ? "quest"
      : list === "prerequisiteEdits"
        ? "prerequisite"
        : "project");
  if (
    kind !== "project" &&
    kind !== "milestone" &&
    kind !== "quest" &&
    kind !== "prerequisite"
  )
    fail(`${path}.kind`, "unsupported edit kind");
  let payload: CoordinatorEdit["payload"];
  if (kind === "project")
    payload = projectPayload(input.payload, `${path}.payload`);
  else if (kind === "milestone")
    payload = milestonePayload(input.payload, `${path}.payload`);
  else if (kind === "quest")
    payload = questPayload(input.payload, `${path}.payload`);
  else payload = prerequisitePayload(input.payload, `${path}.payload`);
  if (
    kind === "project" &&
    targetId === null &&
    !Object.prototype.hasOwnProperty.call(payload, "name")
  )
    fail(`${path}.payload`, "new projects require name");
  if (
    kind === "milestone" &&
    targetId === null &&
    !Object.prototype.hasOwnProperty.call(payload, "title")
  )
    fail(`${path}.payload`, "new milestones require title");
  if (
    kind === "quest" &&
    targetId === null &&
    !Object.prototype.hasOwnProperty.call(payload, "title")
  )
    fail(`${path}.payload`, "new quests require title");
  if (
    kind === "prerequisite" &&
    targetId === null &&
    (payload as CoordinatorPrerequisitePayload).action !== "add"
  )
    fail(`${path}.payload`, "new prerequisite items must add a link");
  if (
    kind === "prerequisite" &&
    targetId !== null &&
    (payload as CoordinatorPrerequisitePayload).action !== "remove"
  )
    fail(`${path}.payload`, "existing prerequisite items must remove a link");
  return { itemId, targetId, expectedVersion, kind, payload };
}

function recommendations(value: unknown) {
  const input = object(value, "recommendations");
  exactKeys(input, ["assignments", "equipment"], "recommendations");
  const assignmentsValue = required<unknown[]>(
    input,
    "assignments",
    "recommendations",
  );
  const equipmentValue = required<unknown[]>(
    input,
    "equipment",
    "recommendations",
  );
  if (!Array.isArray(assignmentsValue) || assignmentsValue.length > 25)
    fail("recommendations.assignments", "must contain at most 25 entries");
  if (!Array.isArray(equipmentValue) || equipmentValue.length > 25)
    fail("recommendations.equipment", "must contain at most 25 entries");
  const assignments = assignmentsValue.map((entry, index) => {
    const path = `recommendations.assignments[${index}]`;
    const row = object(entry, path);
    exactKeys(row, ["questId", "agentId", "reason"], path);
    const result: CoordinatorRecommendation = {
      questId: uuid(required(row, "questId", path), `${path}.questId`),
      agentId: uuid(required(row, "agentId", path), `${path}.agentId`),
    };
    if (row.reason !== undefined)
      result.reason = text(row.reason, `${path}.reason`, 2_000);
    return result;
  });
  const equipment = equipmentValue.map((entry, index) => {
    const path = `recommendations.equipment[${index}]`;
    const row = object(entry, path);
    exactKeys(row, ["agentId", "capabilityId", "reason"], path);
    const result: CoordinatorEquipmentRecommendation = {
      agentId: uuid(required(row, "agentId", path), `${path}.agentId`),
      capabilityId: uuid(
        required(row, "capabilityId", path),
        `${path}.capabilityId`,
      ),
    };
    if (row.reason !== undefined)
      result.reason = text(row.reason, `${path}.reason`, 2_000);
    return result;
  });
  return { assignments, equipment };
}

function graphChecks(edits: CoordinatorEdit[]) {
  const byTarget = new Map<string, CoordinatorEdit>();
  const projects = new Map<string, string | null>();
  for (const item of edits) {
    if (byTarget.has(item.itemId))
      fail("edits", `duplicate itemId ${item.itemId}`);
    byTarget.set(item.itemId, item);
    if (item.targetId && byTarget.has(item.targetId)) {
      // A target can only be selected once per proposal, even when two edits
      // arrive through separate arrays.
      fail("edits", `duplicate targetId ${item.targetId}`);
    }
    if (item.targetId) byTarget.set(item.targetId, item);
    if (item.kind === "project")
      projects.set(item.targetId ?? item.itemId, item.targetId);
    if (item.kind === "milestone")
      projects.set(
        item.targetId ?? item.itemId,
        (item.payload as CoordinatorMilestonePayload).projectId,
      );
    if (item.kind === "quest")
      projects.set(
        item.targetId ?? item.itemId,
        (item.payload as CoordinatorQuestPayload).projectId ?? null,
      );
  }
  const questParents = new Map<string, string>();
  for (const item of edits) {
    if (item.kind !== "quest") continue;
    const payload = item.payload as CoordinatorQuestPayload;
    const id = item.targetId ?? item.itemId;
    if (payload.parentQuestId) {
      if (payload.parentQuestId === id)
        fail("questEdits", "a quest cannot be its own parent");
      questParents.set(id, payload.parentQuestId);
      const parentProject = projects.get(payload.parentQuestId);
      const project = projects.get(id);
      if (
        parentProject !== undefined &&
        project !== undefined &&
        parentProject !== project
      )
        fail("questEdits", "parent quests must stay in the same project");
    }
    if (payload.milestoneId) {
      const milestoneProject = projects.get(payload.milestoneId);
      const project = projects.get(id);
      if (
        milestoneProject !== undefined &&
        project !== undefined &&
        milestoneProject !== project
      )
        fail("questEdits", "milestones must stay in the same project");
    }
  }
  for (const start of questParents.keys()) {
    const path = new Set<string>();
    let current: string | undefined = start;
    while (current) {
      if (path.has(current)) fail("questEdits", "parent quest cycle");
      path.add(current);
      current = questParents.get(current);
    }
  }
  const prereqEdges = edits
    .filter((item) => item.kind === "prerequisite")
    .map((item) => item.payload as CoordinatorPrerequisitePayload);
  const edgeKeys = new Set<string>();
  const graph = new Map<string, Set<string>>();
  for (const edge of prereqEdges) {
    const edgeKey = `${edge.action}:${edge.questId}:${edge.prerequisiteQuestId}`;
    if (edgeKeys.has(edgeKey))
      fail("prerequisiteEdits", "duplicate prerequisite command");
    edgeKeys.add(edgeKey);
    const project = projects.get(edge.questId);
    const prerequisiteProject = projects.get(edge.prerequisiteQuestId);
    if (
      project !== undefined &&
      prerequisiteProject !== undefined &&
      project !== prerequisiteProject
    )
      fail("prerequisiteEdits", "prerequisites must stay in the same project");
    if (edge.action === "remove") continue;
    const outgoing = graph.get(edge.questId) ?? new Set<string>();
    outgoing.add(edge.prerequisiteQuestId);
    graph.set(edge.questId, outgoing);
  }
  const visit = (id: string, visiting: Set<string>, visited: Set<string>) => {
    if (visiting.has(id)) fail("prerequisiteEdits", "prerequisite cycle");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const next of graph.get(id) ?? []) visit(next, visiting, visited);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of graph.keys()) visit(id, new Set(), new Set());
}

/**
 * Resolve only references represented by this proposal. IDs outside that set
 * remain unresolved here and must be checked against locked owner/project rows
 * by the future transaction runtime; this pure slice never assumes them valid.
 */
export function coordinatorReferenceResolution(value: unknown): {
  known: string[];
  external: string[];
} {
  const proposal = validateCoordinatorProposal(value);
  const edits = [
    ...proposal.projectEdits,
    ...proposal.questEdits,
    ...proposal.prerequisiteEdits,
  ];
  const known = new Set<string>();
  const references = new Set<string>();
  for (const item of edits) {
    known.add(item.itemId);
    if (item.targetId) known.add(item.targetId);
    if (item.kind === "milestone") {
      references.add((item.payload as CoordinatorMilestonePayload).projectId);
    } else if (item.kind === "quest") {
      const payload = item.payload as CoordinatorQuestPayload;
      if (payload.projectId) references.add(payload.projectId);
      if (payload.parentQuestId) references.add(payload.parentQuestId);
      if (payload.milestoneId) references.add(payload.milestoneId);
    } else if (item.kind === "prerequisite") {
      const payload = item.payload as CoordinatorPrerequisitePayload;
      references.add(payload.projectId);
      references.add(payload.questId);
      references.add(payload.prerequisiteQuestId);
    }
  }
  const sorted = (values: Set<string>) =>
    [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    known: sorted(new Set([...references].filter((id) => known.has(id)))),
    external: sorted(new Set([...references].filter((id) => !known.has(id)))),
  };
}

export function coordinatorLiveEditError(proposal: CoordinatorProposal) {
  for (const edit of proposal.projectEdits) {
    if (edit.kind !== "project")
      return "Coordinator plans cannot edit milestones.";
    const payload = edit.payload as CoordinatorProjectPayload;
    if (
      payload.state !== undefined ||
      payload.action !== undefined ||
      payload.checkpoint !== undefined
    )
      return "Coordinator plans may only edit a project's name and description.";
  }
  for (const edit of proposal.questEdits) {
    const payload = edit.payload as CoordinatorQuestPayload;
    if (
      payload.parentQuestId !== undefined ||
      payload.milestoneId !== undefined ||
      payload.blockedReason !== undefined ||
      (payload.status !== undefined &&
        (edit.targetId !== null || payload.status !== "ready"))
    )
      return "Coordinator plans may add ready quests or refine quest text and estimates.";
  }
  if (
    proposal.prerequisiteEdits.some(
      (edit) =>
        edit.targetId !== null ||
        (edit.payload as CoordinatorPrerequisitePayload).action !== "add",
    )
  )
    return "Coordinator plans may only add prerequisites.";
  return null;
}

export function validateCoordinatorProposal(
  value: unknown,
): CoordinatorProposal {
  detectCycles(value, "proposal");
  const input = object(value, "proposal");
  exactKeys(
    input,
    [
      "contractVersion",
      "kind",
      "goal",
      "sourceRefs",
      "projectEdits",
      "questEdits",
      "prerequisiteEdits",
      "recommendations",
    ],
    "proposal",
  );
  if (input.contractVersion !== COORDINATOR_CONTRACT_VERSION)
    fail("proposal.contractVersion", "unsupported contract version");
  if (input.kind !== COORDINATOR_PROPOSAL_KIND)
    fail("proposal.kind", "unsupported proposal kind");
  const goal = text(input.goal, "proposal.goal", 10_000, { nonBlank: true });
  const sourceValues = required<unknown[]>(input, "sourceRefs", "proposal");
  if (!Array.isArray(sourceValues) || sourceValues.length > 5)
    fail("proposal.sourceRefs", "must contain at most 5 entries");
  const sourceRefs = sourceValues.map(sourceRef);
  const sourceKeys = sourceRefs.map((entry) => `${entry.kind}:${entry.id}`);
  if (new Set(sourceKeys).size !== sourceKeys.length)
    fail("proposal.sourceRefs", "duplicate source reference");
  const lists = ["projectEdits", "questEdits", "prerequisiteEdits"] as const;
  const allEdits: CoordinatorEdit[] = [];
  const resultLists = {} as Record<(typeof lists)[number], CoordinatorEdit[]>;
  for (const list of lists) {
    const values = required<unknown[]>(input, list, "proposal");
    if (!Array.isArray(values)) fail(`proposal.${list}`, "must be an array");
    const parsed = values.map((entry, index) => edit(entry, index, list));
    for (const row of parsed) {
      if (
        list === "projectEdits" &&
        row.kind !== "project" &&
        row.kind !== "milestone"
      )
        fail(`${list}`, "only project and milestone edits are allowed");
      if (list === "questEdits" && row.kind !== "quest")
        fail(`${list}`, "only quest edits are allowed");
      if (list === "prerequisiteEdits" && row.kind !== "prerequisite")
        fail(`${list}`, "only prerequisite edits are allowed");
    }
    resultLists[list] = parsed;
    allEdits.push(...parsed);
  }
  if (allEdits.length > 25)
    fail("proposal", "must contain at most 25 editable items");
  const recs = recommendations(required(input, "recommendations", "proposal"));
  graphChecks(allEdits);
  return {
    contractVersion: 1,
    kind: COORDINATOR_PROPOSAL_KIND,
    goal,
    sourceRefs,
    projectEdits: resultLists.projectEdits,
    questEdits: resultLists.questEdits,
    prerequisiteEdits: resultLists.prerequisiteEdits,
    recommendations: recs,
  };
}

export function coordinatorProposalChecksum(value: unknown): string {
  const proposal = validateCoordinatorProposal(value);
  return createHash("sha256")
    .update(Buffer.from(canonicalJson(proposal), "utf8"))
    .digest("hex");
}

export function coordinatorEditPayloadChecksum(
  editValue: CoordinatorEdit,
): string {
  return createHash("sha256")
    .update(Buffer.from(canonicalJson(editValue.payload), "utf8"))
    .digest("hex");
}

export function coordinatorSourceProvenance(ref: CoordinatorSourceRef): string {
  const source = sourceRef(ref, 0);
  return canonicalJson({
    kind: source.kind,
    id: source.id,
    version: source.version,
    checksum: source.checksum,
  });
}

export function coordinatorSourceMarker(ref: CoordinatorSourceRef): string {
  return `[source ${coordinatorSourceProvenance(ref)}]`;
}

export function canonicalQuestSourceProjection(input: {
  [key: string]: unknown;
  id: string;
  version: number;
  projectId: string | null;
  title: string;
  notes: string;
  estimateMinutes: number | null;
  status: (typeof QUEST_STATUSES)[number];
  blockedReason: string | null;
  parentQuestId: string | null;
  milestoneId: string | null;
}) {
  const raw = object(input, "quest");
  exactKeys(
    raw,
    [
      "kind",
      "id",
      "version",
      "projectId",
      "title",
      "notes",
      "estimateMinutes",
      "status",
      "blockedReason",
      "parentQuestId",
      "milestoneId",
    ],
    "quest",
  );
  if (raw.kind !== "quest") fail("quest.kind", "must be quest");
  const id = uuid(required(raw, "id", "quest"), "quest.id");
  const version = positiveVersion(
    required(raw, "version", "quest"),
    "quest.version",
  );
  const projectValue = required(raw, "projectId", "quest");
  const titleValue = required(raw, "title", "quest");
  const notesValue = required(raw, "notes", "quest");
  const estimateValue = required(raw, "estimateMinutes", "quest");
  const statusValue = required(raw, "status", "quest");
  const blockedValue = required(raw, "blockedReason", "quest");
  const parentValue = required(raw, "parentQuestId", "quest");
  const milestoneValue = required(raw, "milestoneId", "quest");
  if (!Number.isSafeInteger(estimateValue) && estimateValue !== null)
    fail("quest.estimateMinutes", "must be null or a safe integer");
  if (
    estimateValue !== null &&
    (Number(estimateValue) < 1 || Number(estimateValue) > 2_147_483_647)
  )
    fail(
      "quest.estimateMinutes",
      "must be null or an integer from 1 through 2147483647",
    );
  if (!QUEST_STATUSES.includes(statusValue as (typeof QUEST_STATUSES)[number]))
    fail("quest.status", "unsupported quest status");
  const projectId =
    projectValue === null ? null : uuid(projectValue, "quest.projectId");
  const parentQuestId =
    parentValue === null ? null : uuid(parentValue, "quest.parentQuestId");
  const milestoneId =
    milestoneValue === null ? null : uuid(milestoneValue, "quest.milestoneId");
  const blockedReason =
    blockedValue === null
      ? null
      : text(blockedValue, "quest.blockedReason", 2_000, { trim: true });
  return {
    kind: "quest",
    id,
    version,
    projectId,
    title: text(titleValue, "quest.title", 200),
    notes: text(notesValue, "quest.notes", 10_000),
    estimateMinutes: estimateValue as number | null,
    status: statusValue as (typeof QUEST_STATUSES)[number],
    blockedReason,
    parentQuestId,
    milestoneId,
  };
}

export function coordinatorSourceChecksum(
  kind: "library" | "project_checkpoint",
  value: string,
): string;
export function coordinatorSourceChecksum(
  kind: "quest",
  value: Parameters<typeof canonicalQuestSourceProjection>[0],
): string;
export function coordinatorSourceChecksum(
  kind: unknown,
  value: unknown,
): string {
  if (kind !== "library" && kind !== "project_checkpoint" && kind !== "quest")
    fail("source.kind", "unsupported source kind");
  let body: string;
  if (kind === "quest")
    body = canonicalJson(
      canonicalQuestSourceProjection(
        value as Parameters<typeof canonicalQuestSourceProjection>[0],
      ),
    );
  else {
    if (typeof value !== "string")
      fail("source.body", "must be a string for this source kind");
    body = value;
  }
  const bytes = Buffer.from(body, "utf8");
  if (bytes.byteLength > 32_768)
    fail("source", "source body exceeds 32768 UTF-8 bytes");
  return createHash("sha256").update(bytes).digest("hex");
}

function selectionItem(
  value: unknown,
  index: number,
): CoordinatorSelectionItem {
  const path = `selection.items[${index}]`;
  const input = object(value, path);
  exactKeys(
    input,
    ["itemId", "kind", "targetId", "expectedVersion", "payloadChecksum"],
    path,
  );
  const kind = required(input, "kind", path);
  if (
    kind !== "project" &&
    kind !== "milestone" &&
    kind !== "quest" &&
    kind !== "prerequisite"
  )
    fail(`${path}.kind`, "unsupported selection kind");
  const targetId = nullableUuid(
    required(input, "targetId", path),
    `${path}.targetId`,
  );
  const expectedVersionValue = required(input, "expectedVersion", path);
  const expectedVersion =
    expectedVersionValue === null
      ? null
      : positiveVersion(expectedVersionValue, `${path}.expectedVersion`);
  if ((targetId === null) !== (expectedVersion === null))
    fail(
      path,
      "targetId and expectedVersion must both be null or both be present",
    );
  return {
    itemId: uuid(required(input, "itemId", path), `${path}.itemId`),
    kind,
    targetId,
    expectedVersion,
    payloadChecksum: checksum(
      required(input, "payloadChecksum", path),
      `${path}.payloadChecksum`,
    ),
  };
}

export function selectionDescriptor(
  value: unknown,
): CoordinatorSelectionDescriptor {
  const input = object(value, "selection");
  exactKeys(
    input,
    ["runId", "proposalVersion", "immutableArtifactChecksum", "items"],
    "selection",
  );
  const itemsValue = required<unknown[]>(input, "items", "selection");
  if (
    !Array.isArray(itemsValue) ||
    itemsValue.length === 0 ||
    itemsValue.length > 25
  )
    fail("selection.items", "must contain 1 through 25 entries");
  const items = itemsValue.map(selectionItem);
  if (new Set(items.map((item) => item.itemId)).size !== items.length)
    fail("selection.items", "duplicate itemId");
  items.sort((a, b) =>
    a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0,
  );
  return {
    runId: uuid(required(input, "runId", "selection"), "selection.runId"),
    proposalVersion: positiveVersion(
      required(input, "proposalVersion", "selection"),
      "selection.proposalVersion",
    ),
    immutableArtifactChecksum: checksum(
      required(input, "immutableArtifactChecksum", "selection"),
      "selection.immutableArtifactChecksum",
    ),
    items,
  };
}

export function coordinatorSelectionFingerprint(value: unknown): string {
  const descriptor = selectionDescriptor(value);
  return createHash("sha256")
    .update(
      Buffer.from(
        COORDINATOR_SELECTION_DOMAIN + canonicalJson(descriptor),
        "utf8",
      ),
    )
    .digest("hex");
}

export const selectionFingerprint = coordinatorSelectionFingerprint;
export const validateCoordinatorArtifact = validateCoordinatorProposal;
export const coordinatorArtifactChecksum = coordinatorProposalChecksum;
export const buildSelectionFingerprint = coordinatorSelectionFingerprint;

const FIXTURE_IDS = {
  run: "10000000-0000-4000-8000-000000000001",
  project: "10000000-0000-4000-8000-000000000002",
  questA: "10000000-0000-4000-8000-000000000003",
  milestone: "10000000-0000-4000-8000-000000000005",
  library: "10000000-0000-4000-8000-000000000006",
  checkpoint: "10000000-0000-4000-8000-000000000007",
  agent: "10000000-0000-4000-8000-000000000008",
  capability: "10000000-0000-4000-8000-000000000009",
  projectItem: "10000000-0000-4000-8000-00000000000a",
  questItemA: "10000000-0000-4000-8000-00000000000b",
  questItemB: "10000000-0000-4000-8000-00000000000c",
  prerequisiteItem: "10000000-0000-4000-8000-00000000000d",
} as const;

export function createCoordinatorFixture() {
  const questSource = canonicalQuestSourceProjection({
    kind: "quest",
    id: FIXTURE_IDS.questA,
    version: 3,
    projectId: FIXTURE_IDS.project,
    title: "Read the brief",
    notes: "Keep the source linked.",
    estimateMinutes: 30,
    status: "ready",
    blockedReason: null,
    parentQuestId: null,
    milestoneId: FIXTURE_IDS.milestone,
  });
  return validateCoordinatorProposal({
    contractVersion: 1,
    kind: COORDINATOR_PROPOSAL_KIND,
    goal: "Turn the reviewed source into a small, linked plan.",
    sourceRefs: [
      {
        kind: "library",
        id: FIXTURE_IDS.library,
        version: 2,
        checksum: coordinatorSourceChecksum(
          "library",
          "Source text for the fixture.",
        ),
      },
      {
        kind: "project_checkpoint",
        id: FIXTURE_IDS.project,
        version: 4,
        checksum: coordinatorSourceChecksum(
          "project_checkpoint",
          "Decision: Keep the source linked.\nNext action: Review the plan.",
        ),
      },
      {
        kind: "quest",
        id: FIXTURE_IDS.questA,
        version: 3,
        checksum: coordinatorSourceChecksum("quest", questSource),
      },
    ],
    projectEdits: [
      {
        itemId: FIXTURE_IDS.projectItem,
        targetId: FIXTURE_IDS.project,
        expectedVersion: 4,
        kind: "project",
        payload: {
          checkpoint: {
            lastDecision: "Keep the source linked.",
            nextAction: "Review the plan.",
          },
        },
      },
      {
        itemId: FIXTURE_IDS.milestone,
        targetId: null,
        expectedVersion: null,
        kind: "milestone",
        payload: { projectId: FIXTURE_IDS.project, title: "Review" },
      },
    ],
    questEdits: [
      {
        itemId: FIXTURE_IDS.questItemA,
        targetId: FIXTURE_IDS.questA,
        expectedVersion: 3,
        kind: "quest",
        payload: { projectId: FIXTURE_IDS.project, status: "in_progress" },
      },
      {
        itemId: FIXTURE_IDS.questItemB,
        targetId: null,
        expectedVersion: null,
        kind: "quest",
        payload: {
          projectId: FIXTURE_IDS.project,
          title: "Draft the plan",
          parentQuestId: FIXTURE_IDS.questA,
        },
      },
    ],
    prerequisiteEdits: [
      {
        itemId: FIXTURE_IDS.prerequisiteItem,
        targetId: null,
        expectedVersion: null,
        kind: "prerequisite",
        payload: {
          projectId: FIXTURE_IDS.project,
          questId: FIXTURE_IDS.questItemB,
          prerequisiteQuestId: FIXTURE_IDS.questA,
          action: "add",
        },
      },
    ],
    recommendations: {
      assignments: [
        {
          questId: FIXTURE_IDS.questItemB,
          agentId: FIXTURE_IDS.agent,
          reason: "Draft only.",
        },
      ],
      equipment: [
        {
          agentId: FIXTURE_IDS.agent,
          capabilityId: FIXTURE_IDS.capability,
          reason: "Advisory.",
        },
      ],
    },
  });
}

export const COORDINATOR_FIXTURE = createCoordinatorFixture;
