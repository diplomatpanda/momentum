import { isCapabilityId } from "./agent-policy";
import { isHarnessId } from "./harness";
import { isItemId } from "./db/http";
import { RUN_COMMANDS, type Assignment, type RunCommand } from "./runs";
import { WorkspaceError } from "./workspace";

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
    new Set(input.capabilityIds).size !== input.capabilityIds.length
  )
    invalid(
      "Check the goal, selected inputs, and permissions, then try again.",
    );
  const items = input.items.map((item: unknown) => {
    const { id, version } = object(item);
    if (!isItemId(id) || !positiveVersion(version))
      invalid("The selected references are invalid.");
    return { id, version };
  });
  if (new Set(items.map(({ id }) => id)).size !== items.length)
    invalid("Select each reference once.");
  return {
    requestId: input.requestId,
    questVersion: input.questVersion,
    agentId: input.agentId,
    agentVersion: input.agentVersion,
    harnessId: String(input.harnessId ?? "mock"),
    goal: input.goal,
    includeQuestNotes: input.includeQuestNotes,
    items,
    capabilityIds: input.capabilityIds,
    scenario: input.scenario,
  };
}

export function readRunCommand(value: unknown) {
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
  const assignment =
    action === "retry" || action === "revise"
      ? readAssignment({ ...object(input.assignment), requestId })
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
