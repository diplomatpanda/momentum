import {
  isItemId,
  mutationError,
  readBoundedJson,
  rejectCrossOriginWrite,
} from "../../../../../../lib/db/http";
import {
  getMovementReviewReader,
  openMovementReviewReader,
  refreshMovementReviewReader,
} from "../../../../../../lib/db/movement-review-reader";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(_: Request, context: Context) {
  const id = (await context.params).id;
  if (!isItemId(id))
    return Response.json({ error: "Review item not found." }, { status: 404 });
  try {
    const result = await getMovementReviewReader(id);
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
      { error: "Send a JSON reader request." },
      { status: 415 },
    );
  const body = await readBoundedJson(request, 8_192);
  const payload = body.payload;
  const action =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>).action
      : undefined;
  if (
    body.tooLarge ||
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload) ||
    typeof (payload as Record<string, unknown>).requestId !== "string" ||
    !isItemId((payload as Record<string, unknown>).requestId) ||
    (action !== undefined && action !== "open" && action !== "refresh")
  )
    return Response.json(
      { error: "Provide a request ID to refresh the approved reader preview." },
      { status: 400 },
    );
  try {
    if (action === "open") {
      const opened = await openMovementReviewReader(id);
      return opened
        ? Response.json(opened, {
            headers: { "Cache-Control": "no-store" },
          })
        : Response.json({ error: "Review item not found." }, { status: 404 });
    }
    return Response.json(
      await refreshMovementReviewReader(
        id,
        String((payload as Record<string, unknown>).requestId),
        request.signal,
      ),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
