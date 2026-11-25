import {
  isItemId,
  mutationError,
  readBoundedJson,
  rejectCrossOriginWrite,
} from "../../../../../../../lib/db/http";
import { getMovementReviewAssistantPreflight } from "../../../../../../../lib/db/movement-review-assistant";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const id = (await context.params).id;
  if (!isItemId(id))
    return Response.json({ error: "Review item not found." }, { status: 404 });
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    return Response.json(
      { error: "Send a JSON preflight request." },
      { status: 415 },
    );
  const body = await readBoundedJson(request, 16_384);
  if (
    body.tooLarge ||
    !body.payload ||
    typeof body.payload !== "object" ||
    Array.isArray(body.payload)
  )
    return Response.json(
      { error: "Send a bounded preflight request." },
      { status: 400 },
    );
  try {
    return Response.json(
      await getMovementReviewAssistantPreflight(
        id,
        body.payload as Record<string, unknown>,
      ),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
