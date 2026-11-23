import { ReviewCollectionsIndex } from "../../components/review-collections-index";
import type { ReviewCollectionSummary } from "../../lib/collections";
import { listReviewCollections } from "../../lib/db/review-collections";

export const dynamic = "force-dynamic";

export default async function CollectionsPage() {
  let collections: ReviewCollectionSummary[] = [];
  try {
    collections = await listReviewCollections();
  } catch {
    // The client shows the empty state while the database is unavailable.
  }
  return <ReviewCollectionsIndex initial={collections} />;
}
