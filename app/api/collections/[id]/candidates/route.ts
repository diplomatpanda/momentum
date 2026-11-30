import { notFound } from "next/navigation";
import { isItemId } from "../../../../../lib/db/http";
import { listReviewCollectionCandidates } from "../../../../../lib/db/review-collections";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  const query = new URL(request.url).searchParams.get("query") ?? "";
  return Response.json({
    candidates: await listReviewCollectionCandidates(query),
  });
}
