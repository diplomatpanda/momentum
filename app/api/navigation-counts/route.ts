import { getMovementReviewCounts } from "../../../lib/db/movement-review";
import { getRunHistory } from "../../../lib/db/run-history";

export const dynamic = "force-dynamic";

export async function GET() {
  const [review, runs] = await Promise.allSettled([
    getMovementReviewCounts(),
    getRunHistory(),
  ]);
  return Response.json(
    {
      pendingReview:
        review.status === "fulfilled" ? review.value.pending : undefined,
      runsAwaitingReview:
        runs.status === "fulfilled" ? runs.value.laneCounts.review : undefined,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
