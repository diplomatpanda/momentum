import { POST as createArea } from "../../app/api/areas/route";
import { PATCH as changeArea } from "../../app/api/areas/[id]/route";
import { POST as createProject } from "../../app/api/projects/route";
import { PATCH as changeProject } from "../../app/api/projects/[id]/route";
import { POST as createQuest } from "../../app/api/quest-groups/route";
import { PATCH as changeQuest } from "../../app/api/quest-groups/[id]/route";
import { POST as createTask } from "../../app/api/tasks/route";
import { PATCH as changeTask } from "../../app/api/tasks/[id]/route";
import { POST as createItem } from "../../app/api/library/route";
import { PATCH as changeItem } from "../../app/api/library/[id]/route";
import { POST as convertScratch } from "../../app/api/library/[id]/scratch/route";
import { POST as createPerson } from "../../app/api/people/route";
import { PATCH as changePerson } from "../../app/api/people/[id]/route";
import { POST as createCollection } from "../../app/api/collections/route";
import { POST as changeCollection } from "../../app/api/collections/[id]/actions/route";
import { PUT as changeWeek } from "../../app/api/weekly-shortlist/route";
import { PATCH as changePrompt } from "../../app/api/prompts/route";
import { PUT as changeHabitCheckIn } from "../../app/api/habit-check-ins/[id]/route";
import { POST as completeRecurringTask } from "../../app/api/recurring-tasks/[id]/complete/route";
import { currentWorkspaceWeek } from "../weekly-shortlist";
import { isWorkflowKind, RETIRED_WORKFLOW_MESSAGE } from "./product-workflows";
import type {
  OfflineCommand,
  OfflineFields,
  OperationRecord,
} from "../offline-operation";

type Handler = (
  request: Request,
  context: { params: Promise<{ id: string }> },
) => Promise<Response>;
type Target = {
  handler: Handler;
  method: string;
  fields: OfflineFields;
  query?: string;
};

function requireFields(fields: OfflineFields, allowed: string) {
  const keys = new Set(allowed.split(" "));
  if (Object.keys(fields).some((k) => !keys.has(k)))
    throw new Error("Unsupported offline fields.");
}

const createRules: Record<string, [Handler, string]> = {
  area: [createArea, "name description"],
  project: [
    createProject,
    "name description parentProjectId areaId priority targetWindow",
  ],
  quest: [createQuest, "title notes projectId"],
  task: [
    createTask,
    "title notes projectId questGroupId estimateMinutes blockedReason",
  ],
  library: [createItem, "body text kind tags noteSubtype noteSubtypes"],
  person: [
    createPerson,
    "displayName notes organization aliases contactChannels",
  ],
  collection: [createCollection, "name"],
};

const updateRules: Record<string, [Handler, string]> = {
  area: [changeArea, "name description"],
  project: [
    changeProject,
    "name description areaId parentProjectId state priority targetWindow checkpoint",
  ],
  quest: [changeQuest, "title notes projectId membership"],
  task: [
    changeTask,
    "title notes projectId status estimateMinutes blockedReason priority targetWindow parentQuestId milestoneId",
  ],
  library: [changeItem, "title body tags noteSubtype noteSubtypes"],
  person: [
    changePerson,
    "displayName notes organization aliases contactChannels",
  ],
  prompt: [changePrompt, "body"],
};

function targetFor(
  op: OfflineCommand,
  record: OperationRecord | null,
): Target | null {
  const { kind, action, changes, requestId, id } = op;
  const version = record?.version ?? 0;
  if (kind === "workflow" && (action === "create" || action === "update")) {
    requireFields(changes, "workflowKind payload status");
    const workflowKind = record?.data.workflowKind ?? changes.workflowKind;
    if (typeof workflowKind !== "string" || !isWorkflowKind(workflowKind))
      return null;
    return {
      // Retired workflow writes are permanent conflicts. Returning 409 keeps
      // applyOfflineCommand from recording a receipt, so the original draft
      // remains in the device outbox for the owner to download or discard.
      handler: async () =>
        Response.json(
          { error: RETIRED_WORKFLOW_MESSAGE, recoverable: true },
          { status: 409, headers: { "Cache-Control": "no-store" } },
        ),
      method: "POST",
      fields: {
        requestId: record?.data.requestId ?? requestId,
        workflowKind,
        payload: changes.payload ?? record?.data.payload,
        status: changes.status ?? record?.data.status,
      },
    };
  }
  if (
    kind === "habit_check_in" &&
    (action === "create" || action === "update")
  ) {
    requireFields(changes, "habitId checkInDate completed");
    const habitId = changes.habitId ?? record?.data.habitId;
    const checkInDate = changes.checkInDate ?? record?.data.checkInDate;
    const completed = changes.completed ?? record?.data.completed;
    if (
      typeof habitId !== "string" ||
      typeof checkInDate !== "string" ||
      typeof completed !== "boolean"
    )
      return null;
    return {
      handler: changeHabitCheckIn,
      method: "PUT",
      fields: {
        habitId,
        checkInDate,
        completed,
        version: action === "create" ? 0 : version,
      },
    };
  }
  if (kind === "recurring_task" && action === "complete" && record) {
    requireFields(changes, "occurrenceId occurrenceVersion");
    if (
      typeof changes.occurrenceId !== "string" ||
      !Number.isSafeInteger(Number(changes.occurrenceVersion))
    )
      return null;
    return {
      handler: completeRecurringTask,
      method: "POST",
      fields: {
        requestId,
        version,
        occurrenceId: changes.occurrenceId,
        occurrenceVersion: Number(changes.occurrenceVersion),
      },
    };
  }
  if (action === "create" && Object.hasOwn(createRules, kind)) {
    const [handler, allowed] = createRules[kind];
    requireFields(changes, allowed);
    const fields = { ...changes, requestId };
    return {
      handler,
      method: "POST",
      fields:
        kind === "library"
          ? {
              ...fields,
              text: changes.body ?? changes.text,
            }
          : fields,
    };
  }
  if (action === "update" && Object.hasOwn(updateRules, kind) && record) {
    const [handler, allowed] = updateRules[kind];
    requireFields(changes, allowed);
    const fields = { ...changes, version };
    if (kind === "library")
      return {
        handler,
        method: "PATCH",
        fields: {
          ...fields,
          title: changes.title ?? record.data.title,
        },
      };
    if (kind === "prompt")
      return {
        handler,
        method: "PATCH",
        fields: {
          ...fields,
          key: record.data.key ?? record.data.promptKey,
          companionId: record.data.companionId ?? null,
        },
      };
    return { handler, method: "PATCH", fields };
  }
  if (action === "convert" && kind === "library") {
    requireFields(changes, "target");
    return {
      handler: convertScratch,
      method: "POST",
      fields: { version, target: changes.target },
    };
  }
  if (
    kind === "collection" &&
    ["archive", "restore", "reorder", "add", "remove"].includes(action)
  ) {
    const allowed =
      action === "reorder"
        ? "orderedItemIds"
        : action === "add" || action === "remove"
          ? "itemId itemVersion memberVersion"
          : "";
    requireFields(changes, allowed);
    return {
      handler: changeCollection,
      method: "POST",
      fields: { ...changes, requestId, action, collectionVersion: version },
    };
  }
  if ((action === "archive" || action === "restore") && record) {
    requireFields(changes, "");
    const archived = action === "archive";
    if (kind === "library")
      return {
        handler: changeItem,
        method: "PATCH",
        fields: { version, status: archived ? "archived" : "active" },
      };
    if (kind === "task")
      return {
        handler: changeTask,
        method: "PATCH",
        fields: { version, action },
      };
    if (kind === "area")
      return {
        handler: changeArea,
        method: "PATCH",
        fields: { version, archived },
      };
    if (kind === "project")
      return {
        handler: changeProject,
        method: "PATCH",
        fields: archived
          ? { version, state: "archived" }
          : { version, action: "restore" },
      };
  }
  if (kind === "week" && action === "reorder") {
    requireFields(changes, "items");
    if (id !== currentWorkspaceWeek()) return null;
    return {
      handler: changeWeek,
      method: "PUT",
      fields: { weekStart: id, items: changes.items, expectedVersion: version },
      query: "?week=current",
    };
  }
  return null;
}

/** Only explicit domain commands enter this bridge. There is no client-supplied URL, SQL or permission change. */
export async function dispatchOfflineCommand(
  op: OfflineCommand,
  record: OperationRecord | null,
) {
  let target: Target | null;
  try {
    target = targetFor(op, record);
  } catch {
    target = null;
  }
  if (!target)
    return Response.json(
      { error: "This action requires review in the connected workspace." },
      { status: 422 },
    );
  const request = new Request(
    "http://localhost/api/sync/domain" + (target.query ?? ""),
    {
      method: target.method,
      headers: {
        "content-type": "application/json",
        ...(op.restoreGeneration
          ? { "X-Momentum-Restore-Generation": op.restoreGeneration }
          : {}),
      },
      body: JSON.stringify(target.fields),
    },
  );
  return target.handler(request, { params: Promise.resolve({ id: op.id }) });
}
