"use client";

import Link from "next/link";
import { WeeklyAddButton } from "./weekly-add-button";

export function LibraryReviewEntry({
  itemId,
  review,
  archived,
}: {
  itemId: string;
  review: boolean;
  archived: boolean;
}) {
  if (archived && !review) return null;
  if (!review) return <WeeklyAddButton kind="review" id={itemId} />;
  return (
    <div className="library-source-link">
      <Link
        className="secondary-button"
        href={`/movement/review?item=${encodeURIComponent(itemId)}`}
      >
        Open in Movement Review
      </Link>
    </div>
  );
}
