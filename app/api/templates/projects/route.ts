import {
  createProjectTemplate,
  listProjectTemplates,
  type TemplateQuestFields,
} from "../../../../lib/db/templates";
import {
  isItemId,
  readJsonBody,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ templates: await listProjectTemplates() });
  } catch (error) {
    return workspaceMutationError(error);
  }
}

function validQuest(value: unknown): value is TemplateQuestFields {
  if (!value || typeof value !== "object") return false;
  const quest = value as Record<string, unknown>;
  return (
    typeof quest.title === "string" &&
    Boolean(quest.title.trim()) &&
    (quest.notes === undefined || typeof quest.notes === "string") &&
    (quest.estimateMinutes === undefined ||
      quest.estimateMinutes === null ||
      (Number.isInteger(quest.estimateMinutes) &&
        Number(quest.estimateMinutes) > 0)) &&
    (quest.blockedReason === undefined ||
      quest.blockedReason === null ||
      typeof quest.blockedReason === "string")
  );
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (
    !payload ||
    !isItemId(payload.requestId) ||
    typeof payload.name !== "string" ||
    !payload.name.trim() ||
    (payload.description !== undefined &&
      typeof payload.description !== "string") ||
    (payload.quests !== undefined &&
      (!Array.isArray(payload.quests) || !payload.quests.every(validQuest)))
  )
    return Response.json(
      { error: "Provide a valid project template." },
      { status: 400 },
    );
  try {
    const template = await createProjectTemplate({
      requestId: payload.requestId,
      name: payload.name,
      description: payload.description,
      quests: payload.quests,
    });
    return Response.json({ template }, { status: 201 });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
