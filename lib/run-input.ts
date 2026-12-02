import { isCapabilityId } from "./agent-policy";
import {
  isWorkflowPromptKey,
  workflowPromptKeyForProductWorkflow,
} from "./prompt-template";
import { isHarnessId, OPENCODE_GO_HARNESS } from "./harness";
import { GENERALIST_AGENT_ID } from "./generalist";
import { isItemId } from "./db/http";
import {
  RUN_COMMANDS,
  type Assignment,
  type PreflightAction,
  type RunCommand,
} from "./runs";
import { WorkspaceError } from "./workspace";
import type { AssignmentExecutionMode } from "./assignment-matching";

function invalid(message: string): never {
  throw new WorkspaceError(message, 400);
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    invalid("Provide a valid simulation request.");
  return value as Record<string, unknown>;
}

function positiveVersion(value: unknown): value is number {
  return (
    Number.isSafeInteger(value) &&
    Number(value) >= 1 &&
    Number(value) <= 2147483647
  );
}

function preflightFingerprint(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

function readContext(value: unknown): Assignment["context"] {
  if (value === undefined) return undefined;
  const { quest, project } = object(value);
  if (typeof quest !== "boolean" || typeof project !== "boolean")
    invalid("Choose which parent context to include.");
  return { quest, project };
}

function readItems(value: unknown): Assignment["items"] {
  if (!Array.isArray(value) || value.length > 5)
    invalid("Select up to five Library references.");
  const items = value.map((item: unknown) => {
    const { id, version } = object(item);
    if (!isItemId(id) || !positiveVersion(version))
      invalid("The selected references are invalid.");
    return { id, version };
  });
  if (new Set(items.map(({ id }) => id)).size !== items.length)
    invalid("Select each reference once.");
  return items;
}

export function readAssignment(value: unknown): Assignment {
  const input = object(value);
  if (
    !isItemId(input.requestId) ||
    !isItemId(input.agentId) ||
    (input.harnessId !== undefined && !isHarnessId(input.harnessId)) ||
    !positiveVersion(input.questVersion) ||
    !positiveVersion(input.agentVersion) ||
    typeof input.goal !== "string" ||
    !input.goal.trim() ||
    input.goal.length > 2000 ||
    typeof input.includeQuestNotes !== "boolean" ||
    (input.scenario !== "draft" && input.scenario !== "approval") ||
    !Array.isArray(input.items) ||
    input.items.length > 5 ||
    !Array.isArray(input.capabilityIds) ||
    !input.capabilityIds.every(isCapabilityId) ||
    new Set(input.capabilityIds).size !== input.capabilityIds.length ||
    (input.preflightFingerprint !== undefined &&
      !preflightFingerprint(input.preflightFingerprint)) ||
    (input.priorArtifactMode !== undefined &&
      (typeof input.priorArtifactMode !== "string" ||
        !["full", "excerpt", "omit"].includes(input.priorArtifactMode))) ||
    (input.workflowPromptKey !== undefined &&
      (!isWorkflowPromptKey(input.workflowPromptKey) ||
        input.workflowPromptKey === "quest-assignment" ||
        !workflowPromptKeyForProductWorkflow(input.workflowPromptKey)))
  )
    invalid(
      "Check the goal, selected inputs, and permissions, then try again.",
    );
  const items = readItems(input.items);
  const context = readContext(input.context);
  return {
    requestId: input.requestId,
    questVersion: input.questVersion,
    agentId: input.agentId,
    agentVersion: input.agentVersion,
    harnessId: String(input.harnessId ?? "mock"),
    goal: input.goal,
    includeQuestNotes: input.includeQuestNotes,
    ...(context ? { context } : {}),
    items,
    capabilityIds: input.capabilityIds,
    scenario: input.scenario,
    ...(preflightFingerprint(input.preflightFingerprint)
      ? { preflightFingerprint: input.preflightFingerprint }
      : {}),
    ...(input.priorArtifactMode
      ? {
          priorArtifactMode:
            input.priorArtifactMode as Assignment["priorArtifactMode"],
        }
      : {}),
    ...(input.workflowPromptKey
      ? { workflowPromptKey: input.workflowPromptKey }
      : {}),
  };
}

/** Convert an owner task delegation into an internal assignment. Runner and grants
 * never come from the browser. The DAL verifies their current server-side scope. */
export function readGeneralistAssignment(value: unknown): Assignment {
  const input = object(value);
  if (input.selection !== "generalist")
    throw new WorkspaceError(
      "Reopen this task to review its Generalist assignment.",
      409,
    );
  if (
    [
      "agentId",
      "agentVersion",
      "harnessId",
      "capabilityIds",
      "scenario",
      "workflowPromptKey",
      "generalist",
    ].some((key) => Object.hasOwn(input, key))
  )
    invalid("Generalist and its permissions are set by Momentum.");
  const manualContext = [
    "includeQuestNotes",
    "context",
    "items",
    "priorArtifactMode",
  ].some((key) => Object.hasOwn(input, key));
  // The previous shape is parsed for replay matching. It cannot start a new run.
  if (
    manualContext &&
    (typeof input.includeQuestNotes !== "boolean" ||
      !Array.isArray(input.items))
  )
    throw new WorkspaceError(
      "Reload Momentum to review the automatically attached context.",
      409,
    );
  const items = manualContext ? readItems(input.items) : [];
  const assignment = readAssignment({
    ...input,
    includeQuestNotes: manualContext ? input.includeQuestNotes : true,
    items,
    agentId: GENERALIST_AGENT_ID,
    agentVersion: 1,
    harnessId: OPENCODE_GO_HARNESS.id,
    scenario: "draft",
    capabilityIds: items.length
      ? ["write_draft", "read_library"]
      : ["write_draft"],
    context: input.context ?? { quest: true, project: true },
  });
  return manualContext
    ? { ...assignment, legacyGeneralistContext: true }
    : assignment;
}

export function readGeneralistPreflightRequest(
  value: unknown,
): PreflightRequest {
  const input = object(value);
  return readAssignmentPreflight(input, readGeneralistAssignment(input));
}

export type PreflightRequest = {
  assignment: Assignment;
  action: PreflightAction;
};

export type AutoPreflightRequest = {
  selection: "auto";
  requestId: string;
  questVersion: number;
  goal: string;
  executionMode: AssignmentExecutionMode;
  includeQuestNotes?: boolean;
  context?: Assignment["context"];
  items?: Assignment["items"];
  workflowPromptKey?: import("./prompt-template").WorkflowPromptKey;
};

/** Read an assignment plus optional retry/revision context without mutating. */
export function readPreflightRequest(
  value: unknown,
): PreflightRequest | AutoPreflightRequest {
  const input = object(value);
  if (input.selection === "auto") {
    const { requestId, questVersion, goal, executionMode } = input;
    if (
      !isItemId(requestId) ||
      !positiveVersion(questVersion) ||
      typeof goal !== "string" ||
      !goal.trim() ||
      goal.length > 2000 ||
      (executionMode !== "live" && executionMode !== "simulated") ||
      (input.includeQuestNotes !== undefined &&
        typeof input.includeQuestNotes !== "boolean") ||
      (input.workflowPromptKey !== undefined &&
        (!isWorkflowPromptKey(input.workflowPromptKey) ||
          input.workflowPromptKey === "quest-assignment" ||
          !workflowPromptKeyForProductWorkflow(input.workflowPromptKey))) ||
      input.action !== undefined
    )
      invalid("Check the goal and try Auto assignment again.");
    const context = readContext(input.context);
    const items =
      input.items === undefined ? undefined : readItems(input.items);
    return {
      selection: "auto",
      requestId,
      questVersion,
      goal: goal.trim(),
      executionMode,
      ...(context ? { context } : {}),
      ...(items ? { items } : {}),
      ...(typeof input.includeQuestNotes === "boolean"
        ? { includeQuestNotes: input.includeQuestNotes }
        : {}),
      ...(input.workflowPromptKey
        ? { workflowPromptKey: input.workflowPromptKey }
        : {}),
    };
  }
  return readAssignmentPreflight(input, readAssignment(input));
}

function readAssignmentPreflight(
  input: Record<string, unknown>,
  assignment: Assignment,
): PreflightRequest {
  const action = input.action;
  if (action === undefined) return { assignment, action: { action: "assign" } };
  if (action !== "retry" && action !== "revise")
    invalid("Preflight action must be retry or revise.");
  if (!isItemId(input.runId) || !positiveVersion(input.version))
    invalid(
      "Retry and revision preflight require the current run and version.",
    );
  if (
    input.note !== undefined &&
    (typeof input.note !== "string" || input.note.length > 2000)
  )
    invalid("The revision note is too long.");
  if (
    action === "revise" &&
    !(typeof input.note === "string" && input.note.trim())
  )
    invalid("Describe what should change.");
  return {
    assignment,
    action: {
      action,
      runId: input.runId,
      version: input.version,
      ...(typeof input.note === "string" && input.note
        ? { note: input.note }
        : {}),
    },
  };
}

export function readRunCommand(value: unknown, useGeneralist = false) {
  const input = object(value);
  const { action, requestId, version, approvalId, note } = input;
  if (
    !RUN_COMMANDS.includes(action as RunCommand) ||
    !isItemId(requestId) ||
    !positiveVersion(version) ||
    (approvalId !== undefined && !isItemId(approvalId)) ||
    (note !== undefined && (typeof note !== "string" || note.length > 2000))
  )
    invalid("Provide a valid decision and current run version.");
  if ((action === "approve" || action === "deny") && !approvalId)
    invalid("Choose the pending approval first.");
  if (action === "revise" && !note?.trim())
    invalid("Describe what should change.");
  const parseAssignment = useGeneralist
    ? readGeneralistAssignment
    : readAssignment;
  const assignment =
    action === "retry" || action === "revise"
      ? parseAssignment({ ...object(input.assignment), requestId })
      : undefined;
  return {
    action: action as RunCommand,
    requestId,
    version,
    approvalId,
    note,
    assignment,
  };
}
