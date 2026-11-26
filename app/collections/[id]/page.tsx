import { notFound } from "next/navigation";
import { CollectionsUnavailable } from "../../../components/collections-unavailable";
import { ReviewCollection } from "../../../components/review-collection";
import type {
  ReviewCollectionCandidate,
  ReviewCollectionView,
} from "../../../lib/collections";
import {
  getReviewCollection,
  listReviewCollectionCandidates,
} from "../../../lib/db/review-collections";
import { isItemId } from "../../../lib/db/http";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Collection" };

export default async function CollectionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  let collection: ReviewCollectionView | null;
  let candidates: ReviewCollectionCandidate[];
  try {
    [collection, candidates] = await Promise.all([
      getReviewCollection(id),
      listReviewCollectionCandidates(),
    ]);
  } catch {
    return <CollectionsUnavailable retryHref={`/collections/${id}`} />;
  }
  if (!collection) notFound();
  return <ReviewCollection initial={collection} candidates={candidates} />;
}
