import { notFound } from "next/navigation";
import { getReviewCollection } from "../../../../lib/db/review-collections";
import { isItemId, workspaceUnavailable } from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  try {
    const collection = await getReviewCollection(id);
    return collection
      ? Response.json(
          { collection },
          { headers: { "Cache-Control": "no-store" } },
        )
      : Response.json({ error: "Collection not found." }, { status: 404 });
  } catch {
    return workspaceUnavailable();
  }
}
