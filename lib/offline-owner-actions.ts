import type { OfflineWorkspaceRecord } from "./offline-workspace-client";
import type { WeeklyItemRef } from "./weekly-shortlist";
import { isFields } from "./offline-operation";
import {
  autoAssignmentMode,
  bestCompanion,
  draftHarness,
} from "./assignment-matching";
import { BUILT_IN_HARNESSES } from "./harness";
import { DEFAULT_QUEST_ASSIGNMENT_PROMPT } from "./prompt-template";

export function weeklyRefs(payload: unknown): WeeklyItemRef[] {
  if (!isFields(payload) || !Array.isArray(payload.items)) return [];
  return payload.items.flatMap((row): WeeklyItemRef[] => {
    if (!isFields(row)) return [];
    if (
      typeof row.id === "string" &&
      (row.kind === "task" || row.kind === "quest" || row.kind === "review")
    )
      return [{ kind: row.kind, id: row.id }];
    // Accept the previous cached shape when upgrading an enrolled device.
    if (typeof row.reviewItemId === "string")
      return [{ kind: "review", id: row.reviewItemId }];
    if (typeof row.questGroupId === "string")
      return [{ kind: "quest", id: row.questGroupId }];
    if (typeof row.questId === "string")
      return [{ kind: "task", id: row.questId }];
    return [];
  });
}

export function updateWeeklyRefs(
  current: WeeklyItemRef[],
  item: WeeklyItemRef,
  action: "toggle" | "earlier" | "later",
) {
  const at = current.findIndex(
    (ref) => ref.id === item.id && ref.kind === item.kind,
  );
  if (action === "toggle")
    return at < 0
      ? [...current, item]
      : current.filter((_, index) => index !== at);
  const to = at + (action === "earlier" ? -1 : 1);
  if (at < 0 || to < 0 || to >= current.length) return current;
  const reordered = [...current];
  [reordered[at], reordered[to]] = [reordered[to], reordered[at]];
  return reordered;
}

export function offlineAutoStart(
  records: OfflineWorkspaceRecord[],
  taskId: string,
  goal: string,
) {
  const data = (record?: OfflineWorkspaceRecord) =>
    isFields(record?.payload) ? record.payload : {};
  const find = (kind: string, id: unknown) =>
    records.find((r) => r.kind === kind && r.id === id);
  const task = find("quest", taskId);
  if (!task || task.status === "archived" || !goal.trim()) return null;
  const detail = data(task);
  const crew = records
    .filter((r) => r.kind === "crew")
    .flatMap((record) => {
      const row = data(record);
      if (!row.enabled || !row.canWriteDraft || row.templateId === "movement")
        return [];
      return [
        {
          id: record.id,
          version: record.version,
          name: String(row.name),
          defaultHarnessId: String(row.defaultHarnessId),
          role: String(row.role),
          specialties: Array.isArray(row.specialties)
            ? row.specialties.map(String)
            : [],
          templateId: String(row.templateId),
          capabilityIds: ["write_draft" as const],
        },
      ];
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  // This is a proposal from cached configuration. The server recomputes runner
  // availability, eligibility and Auto fit before it can accept the intent.
  const harnesses = BUILT_IN_HARNESSES.map((harness) => ({
    ...harness,
    available: true,
  }));
  const mode = autoAssignmentMode(crew, harnesses);
  if (!mode) return null;
  const agent = bestCompanion(
    crew.filter(
      (member) =>
        draftHarness(member, harnesses)?.simulated === (mode === "simulated"),
    ),
    {
      task: [goal, detail.title].join(" "),
      notes: String(detail.notes ?? ""),
      related: [
        data(find("project", detail.projectId)).name,
        data(find("quest_group", detail.questGroupId)).title,
        data(find("library", detail.sourceItemId)).title,
      ]
        .filter(Boolean)
        .join(" "),
    },
  );
  if (!agent) return null;
  const prompt =
    find("prompt", "quest-assignment:" + agent.id) ??
    find("prompt", "quest-assignment");
  return {
    selection: "auto",
    agentId: agent.id,
    agentVersion: agent.version,
    executionMode: mode,
    harnessId: agent.defaultHarnessId,
    goal,
    includeQuestNotes: true,
    promptBody: String(data(prompt).body ?? DEFAULT_QUEST_ASSIGNMENT_PROMPT),
    promptVersion: prompt?.version ?? 1,
  };
}
