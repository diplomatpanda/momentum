import { getPerson } from "../../../../../../lib/db/people";
import {
  getInteraction,
  updateInteraction,
} from "../../../../../../lib/db/people-interactions";
import {
  interactionError,
  parseUpdateInteraction,
} from "../../../../../../lib/db/people-interactions-http";
import {
  isItemId,
  mutationEntityResponse,
  rejectCrossOriginWrite,
} from "../../../../../../lib/db/http";
import { readBoundedJsonBody } from "../../../../../../lib/db/people-interactions-http";

export const dynamic = "force-dynamic";

async function loadOwnedInteraction(personId: string, interactionId: string) {
  if (!(await getPerson(personId))) return null;
  const interaction = await getInteraction(interactionId);
  return interaction?.personId === personId ? interaction : null;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; interactionId: string }> },
) {
  const { id, interactionId } = await params;
  if (!isItemId(id) || !isItemId(interactionId))
    return Response.json({ error: "Interaction not found." }, { status: 404 });
  try {
    const interaction = await loadOwnedInteraction(id, interactionId);
    return interaction
      ? Response.json({ interaction })
      : Response.json({ error: "Interaction not found." }, { status: 404 });
  } catch (error) {
    return interactionError(error);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string; interactionId: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id, interactionId } = await params;
  if (!isItemId(id) || !isItemId(interactionId))
    return Response.json({ error: "Interaction not found." }, { status: 404 });
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    return Response.json(
      { error: "Send a JSON interaction update." },
      { status: 415 },
    );
  let body: unknown;
  try {
    body = await readBoundedJsonBody(request);
  } catch (error) {
    return interactionError(error);
  }
  const payload = parseUpdateInteraction(body);
  if (!payload)
    return Response.json(
      { error: "Provide the current version and valid interaction fields." },
      { status: 400 },
    );
  try {
    if (!(await loadOwnedInteraction(id, interactionId)))
      return Response.json(
        { error: "Interaction not found." },
        { status: 404 },
      );
    const result = await updateInteraction(interactionId, payload);
    if (!result)
      return Response.json(
        { error: "Interaction not found." },
        { status: 404 },
      );
    return mutationEntityResponse({
      key: "interaction",
      value: result.interaction,
      conflict: result.conflict,
      conflictMessage:
        "This interaction changed elsewhere. Refresh and try again.",
    });
  } catch (error) {
    return interactionError(error);
  }
}
