import { applyFollowUpAction } from "../../../../../../../lib/db/people-follow-ups";
import { getDb } from "../../../../../../../lib/db/client";
import {
  interactionError,
  parseFollowUpAction,
  readBoundedJsonBody,
} from "../../../../../../../lib/db/people-interactions-http";
import {
  InteractionConflictError,
  InteractionInputError,
} from "../../../../../../../lib/db/people-interactions";
import {
  isItemId,
  rejectCrossOriginWrite,
} from "../../../../../../../lib/db/http";

export const dynamic = "force-dynamic";

function noStore(response: Response) {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string; interactionId: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return noStore(denied);
  const { id, interactionId } = await params;
  if (!isItemId(id) || !isItemId(interactionId))
    return noStore(
      Response.json({ error: "Interaction not found." }, { status: 404 }),
    );
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    return noStore(
      Response.json(
        { error: "Send a JSON follow-up action." },
        { status: 415 },
      ),
    );
  let body: unknown;
  try {
    body = await readBoundedJsonBody(request);
  } catch (error) {
    return noStore(interactionError(error));
  }
  const payload = parseFollowUpAction(body);
  if (!payload)
    return noStore(
      Response.json(
        { error: "Provide a valid follow-up action." },
        { status: 400 },
      ),
    );
  try {
    const ready = await getDb()
      .sql`SELECT 1 FROM schema_migrations WHERE id='0039_people_followups_privacy'`;
    if (!ready[0])
      return noStore(
        Response.json(
          { error: "Follow-up actions are unavailable." },
          { status: 503 },
        ),
      );
    const result = await applyFollowUpAction({
      ownerKey: "local",
      personId: id,
      interactionId,
      requestId: payload.requestId,
      version: payload.version,
      expectedFollowUpOn: payload.expectedFollowUpOn,
      expectedSnoozedUntil: payload.expectedSnoozedUntil,
      action: payload.action,
      until: payload.until,
      followUpOn: payload.followUpOn,
      resultingInteraction: payload.resultingInteraction,
    });
    if (!result)
      return noStore(
        Response.json({ error: "Interaction not found." }, { status: 404 }),
      );
    return noStore(Response.json({ followUp: result }));
  } catch (error) {
    if (
      error instanceof InteractionConflictError ||
      error instanceof InteractionInputError
    )
      return noStore(
        Response.json({ error: error.message }, { status: error.status }),
      );
    return noStore(
      Response.json(
        { error: "Follow-up actions are unavailable." },
        { status: 503 },
      ),
    );
  }
}
