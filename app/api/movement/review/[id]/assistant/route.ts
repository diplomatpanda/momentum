import {
  isItemId,
  mutationError,
  readBoundedJson,
  rejectCrossOriginWrite,
} from "../../../../../../lib/db/http";
import {
  getMovementReviewAssistant,
  submitMovementReviewAssistant,
} from "../../../../../../lib/db/movement-review-assistant";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(_: Request, context: Context) {
  const id = (await context.params).id;
  if (!isItemId(id))
    return Response.json({ error: "Review item not found." }, { status: 404 });
  try {
    const result = await getMovementReviewAssistant(id);
    return result
      ? Response.json(result, { headers: { "Cache-Control": "no-store" } })
      : Response.json({ error: "Review item not found." }, { status: 404 });
  } catch (error) {
    return mutationError(error, "workspace");
  }
}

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
      { error: "Send a JSON assistant request." },
      { status: 415 },
    );
  const body = await readBoundedJson(request, 32_768);
  if (
    body.tooLarge ||
    !body.payload ||
    typeof body.payload !== "object" ||
    Array.isArray(body.payload)
  )
    return Response.json(
      { error: "Send a bounded assistant request." },
      { status: 400 },
    );
  try {
    const result = await submitMovementReviewAssistant(
      id,
      body.payload as Record<string, unknown>,
    );
    return Response.json(result, { status: result.created ? 201 : 200 });
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
