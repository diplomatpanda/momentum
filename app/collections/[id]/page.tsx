import { notFound } from "next/navigation";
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
    return (
      <section
        className="collection-index"
        aria-labelledby="collection-unavailable"
      >
        <span className="eyebrow">Manual review</span>
        <h1 id="collection-unavailable">Collections unavailable</h1>
        <p className="screen-description">
          Workspace data could not be loaded. Try again in a moment.
        </p>
        <p className="form-error" role="alert">
          Workspace unavailable. Try again in a moment.
        </p>
        <a className="secondary-button" href={`/collections/${id}`}>
          Try again
        </a>
      </section>
    );
  }
  if (!collection) notFound();
  return <ReviewCollection initial={collection} candidates={candidates} />;
}
