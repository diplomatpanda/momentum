import { getPerson } from "../../../../../../lib/db/people";
import { removeRelationship } from "../../../../../../lib/db/people-interactions";
import {
  interactionError,
  parseRemoveRelationship,
} from "../../../../../../lib/db/people-interactions-http";
import {
  isItemId,
  rejectCrossOriginWrite,
} from "../../../../../../lib/db/http";
import { readBoundedJsonBody } from "../../../../../../lib/db/people-interactions-http";

export const dynamic = "force-dynamic";

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string; relationshipId: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id, relationshipId } = await params;
  if (!isItemId(id) || !isItemId(relationshipId))
    return Response.json({ error: "Relationship not found." }, { status: 404 });
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    return Response.json(
      { error: "Send a JSON relationship removal." },
      { status: 415 },
    );
  let body: unknown;
  try {
    body = await readBoundedJsonBody(request);
  } catch (error) {
    return interactionError(error);
  }
  const payload = parseRemoveRelationship(body);
  if (!payload)
    return Response.json(
      { error: "Provide a request ID and current relationship version." },
      { status: 400 },
    );
  try {
    if (!(await getPerson(id)))
      return Response.json({ error: "Person not found." }, { status: 404 });
    const result = await removeRelationship({
      ...payload,
      personId: id,
      relationshipId,
    });
    return result
      ? Response.json({ relationship: result.relationship })
      : Response.json({ error: "Relationship not found." }, { status: 404 });
  } catch (error) {
    return interactionError(error);
  }
}
