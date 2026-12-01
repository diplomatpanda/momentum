import { readJsonBody } from "../../../lib/db/http";
import {
  createReviewCollection,
  listReviewCollections,
} from "../../../lib/db/review-collections";
import {
  isItemId,
  rejectCrossOriginWrite,
  workspaceMutationError,
  workspaceUnavailable,
} from "../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(
      { collections: await listReviewCollections() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return workspaceUnavailable();
  }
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
    payload.name.length > 200
  )
    return Response.json(
      { error: "Provide a request ID and collection name." },
      { status: 400 },
    );
  try {
    const result = await createReviewCollection({
      requestId: payload.requestId,
      name: payload.name,
    });
    return Response.json(result, { status: 200 });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
