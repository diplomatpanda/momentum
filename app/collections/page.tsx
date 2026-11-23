import { CollectionsUnavailable } from "../../components/collections-unavailable";
import { ReviewCollectionsIndex } from "../../components/review-collections-index";
import { listReviewCollections } from "../../lib/db/review-collections";

export const dynamic = "force-dynamic";

export default async function CollectionsPage() {
  try {
    const collections = await listReviewCollections();
    return <ReviewCollectionsIndex initial={collections} />;
  } catch {
    return <CollectionsUnavailable retryHref="/collections" />;
  }
}
