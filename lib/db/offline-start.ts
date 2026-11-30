import { readAssignment } from "../run-input";
import { WorkspaceError } from "../workspace";
import { isItemId } from "./http";
import { getHarnessAvailability } from "./harnesses";
import { getWorkflowPrompt } from "./prompts";
import { assignSimulation, prepareRunPreflight } from "./runs";
import type { OfflineCommand, OperationRecord } from "../offline-operation";

export async function startOfflineAssignment(
  op: OfflineCommand,
  task: OperationRecord,
) {
  const c = op.changes;
  if (
    !isItemId(c.agentId) ||
    !Number.isSafeInteger(c.agentVersion) ||
    typeof c.promptBody !== "string" ||
    !Number.isSafeInteger(c.promptVersion) ||
    typeof c.goal !== "string" ||
    !c.goal.trim() ||
    c.goal.length > 2000 ||
    (c.executionMode !== "simulated" && c.executionMode !== "live") ||
    (c.selection !== "manual" && c.selection !== "auto") ||
    (c.selection === "manual" && typeof c.harnessId !== "string") ||
    (c.includeQuestNotes !== undefined &&
      typeof c.includeQuestNotes !== "boolean")
  )
    throw new WorkspaceError(
      "Reopen the assignment to confirm its task, companion, prompt and execution mode.",
      400,
    );
  const prompt = await getWorkflowPrompt("quest-assignment", c.agentId);
  if (prompt.body !== c.promptBody || prompt.version !== c.promptVersion)
    throw new WorkspaceError(
      "The assignment prompt changed. Review the new prompt before starting.",
      409,
    );
  if (!(await getHarnessAvailability()).workerAvailable) {
    throw new WorkspaceError("Waiting for the agent worker to reconnect.", 429);
  }
  const common = {
    requestId: op.requestId,
    goal: c.goal,
    questVersion: task.version,
    includeQuestNotes: c.includeQuestNotes === true,
  };
  const selection: Parameters<typeof prepareRunPreflight>[1] =
    c.selection === "auto"
      ? {
          ...common,
          selection: "auto" as const,
          executionMode: c.executionMode,
        }
      : {
          assignment: readAssignment({
            ...common,
            agentId: c.agentId,
            agentVersion: c.agentVersion,
            harnessId: c.harnessId,
            scenario: "draft",
            items: c.items ?? [],
            capabilityIds:
              Array.isArray(c.items) && c.items.length
                ? ["read_library", "write_draft"]
                : ["write_draft"],
          }),
          action: { action: "assign" as const },
        };
  const { assignment, preflight } = await prepareRunPreflight(
    task.id,
    selection,
  );
  if (
    preflight.companion.id !== c.agentId ||
    preflight.companion.version !== c.agentVersion ||
    preflight.harness.simulated !== (c.executionMode === "simulated") ||
    (c.harnessId !== undefined && preflight.harness.id !== c.harnessId)
  )
    throw new WorkspaceError(
      "The companion or runner changed. Review this assignment before starting.",
      409,
    );
  // Admission rechecks the scope, grants and fingerprint under its canonical locks.
  const { run } = await assignSimulation(task.id, {
    ...assignment,
    preflightFingerprint: preflight.fingerprint,
  });
  return run.id;
}
