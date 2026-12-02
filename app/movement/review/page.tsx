import {
  MovementReviewWorkspace,
  type ReviewLane,
} from "../../../components/movement-review";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Movement Review" };

export default async function MovementReviewPage({
  searchParams,
}: {
  searchParams: Promise<{
    item?: string | string[];
    lane?: string | string[];
    position?: string | string[];
    from?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const item = Array.isArray(params.item) ? params.item[0] : params.item;
  const from = Array.isArray(params.from) ? params.from[0] : params.from;
  const pendingOnly = from === "library";
  const laneValue = Array.isArray(params.lane) ? params.lane[0] : params.lane;
  const initialLane: ReviewLane =
    !pendingOnly && ["pending", "deferred", "deleted"].includes(laneValue ?? "")
      ? (laneValue as ReviewLane)
      : "pending";
  const positionValue = Array.isArray(params.position)
    ? params.position[0]
    : params.position;
  const initialPosition = positionValue ? Number(positionValue) : undefined;
  const validPosition =
    typeof initialPosition === "number" &&
    Number.isSafeInteger(initialPosition) &&
    initialPosition > 0
      ? initialPosition
      : undefined;
  return (
    <section aria-labelledby="movement-review-page-title">
      <h1 className="sr-only" id="movement-review-page-title">
        Movement Review
      </h1>
      <MovementReviewWorkspace
        key={`${item ?? ""}:${initialLane}:${validPosition ?? ""}:${pendingOnly ? "library" : "all"}`}
        initialItemId={item}
        initialLane={initialLane}
        initialPosition={validPosition}
        pendingOnly={pendingOnly}
      />
    </section>
  );
}
