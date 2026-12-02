import { redirect } from "next/navigation";
import { SavedLibrary } from "../../components/saved-library";
import { MovementReviewWorkspace } from "../../components/movement-review";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Library" };

export default async function LibraryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = new URLSearchParams();
  for (const [key, values] of Object.entries(await searchParams)) {
    for (const value of typeof values === "string"
      ? [values]
      : (values ?? [])) {
      query.append(key, value);
    }
  }

  const view = query.get("view");
  if (!view || !["people", "discover", "notes"].includes(view)) {
    if (query.get("status") === "archived") {
      query.delete("status");
      query.delete("view");
      redirect(query.size ? `/settings/archive?${query}` : "/settings/archive");
    }
  }
  const item = query.get("item") ?? undefined;
  const positionValue = query.get("position");
  const position = positionValue ? Number(positionValue) : undefined;
  const validPosition =
    typeof position === "number" &&
    Number.isSafeInteger(position) &&
    position > 0
      ? position
      : undefined;
  const reviewContent =
    view === "review" ? (
      <MovementReviewWorkspace
        key={`${item ?? ""}:${validPosition ?? ""}`}
        initialItemId={item}
        initialLane="pending"
        initialPosition={validPosition}
        pendingOnly
        embedded
      />
    ) : undefined;
  return <SavedLibrary reviewContent={reviewContent} />;
}
