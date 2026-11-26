import { CollectionsUnavailable } from "../../components/collections-unavailable";
import { ReviewCollectionsIndex } from "../../components/review-collections-index";
import { listReviewCollections } from "../../lib/db/review-collections";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Collections" };

export default async function CollectionsPage() {
  let collections: Awaited<ReturnType<typeof listReviewCollections>>;
  try {
    collections = await listReviewCollections();
  } catch {
    return <CollectionsUnavailable retryHref="/collections" />;
  }
  return <ReviewCollectionsIndex initial={collections} />;
}
