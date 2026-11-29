import { scratchTag } from "../library-kinds";
import { lockMovementReview } from "../movement-review-purge";
import { WorkspaceError } from "../workspace";
import { getDb } from "./client";
import { ensureMovementReviewForContentInTransaction } from "./movement-review";
import { convertLibraryItemToQuestInTransaction } from "./workspace-library";

export async function convertScratchItem(input: {
  itemId: string;
  version: number;
  target: "task" | "note" | "review";
}) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    // Review mutations acquire this lock before locking the Library item.
    if (input.target === "review") await lockMovementReview(tx);

    const [item] = await tx`
      SELECT title, kind, tags, status, version FROM content_items
      WHERE owner_key='local' AND id=${input.itemId}
      FOR UPDATE
    `;
    if (!item) throw new WorkspaceError("Scratch item not found.", 404);
    if (
      item.status !== "active" ||
      Number(item.version) !== input.version ||
      !(item.tags as string[]).includes(scratchTag)
    )
      throw new WorkspaceError(
        "This Scratch item changed. Refresh the list and try again.",
        409,
      );

    const kind =
      input.target === "note" ||
      (input.target === "task" && item.kind === "Review")
        ? "Note"
        : String(item.kind);
    await tx`
      UPDATE content_items
      SET kind=${kind}, tags=array_remove(tags,${scratchTag}), version=version+1, updated_at=now()
      WHERE owner_key='local' AND id=${input.itemId}
    `;

    if (input.target === "task") {
      const { quest } = await convertLibraryItemToQuestInTransaction(tx, {
        itemId: input.itemId,
        title: String(item.title),
      });
      return { target: "task" as const, id: quest.id };
    }
    if (input.target === "review") {
      const review = await ensureMovementReviewForContentInTransaction(tx, {
        contentItemId: input.itemId,
      });
      return { target: "review" as const, id: review.id };
    }
    return { target: "note" as const, id: input.itemId };
  });
}
