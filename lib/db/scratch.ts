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
      SELECT title, body, user_comment, kind, tags, status, version FROM content_items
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

    const task =
      input.target === "task"
        ? await convertLibraryItemToQuestInTransaction(tx, {
            itemId: input.itemId,
            title: String(item.title),
            scratch: {
              notes: [item.body, item.user_comment]
                .filter(Boolean)
                .join("\n\n"),
            },
          })
        : null;
    const kind =
      input.target === "note" ||
      (input.target === "task" && item.kind === "Review")
        ? "Note"
        : String(item.kind);
    await tx`
      UPDATE content_items
      SET kind=${kind}, tags=array_remove(tags,${scratchTag}),
          status=${task ? "archived" : "active"},
          archived_at=CASE WHEN ${task !== null} THEN now() ELSE NULL END,
          version=version+1, updated_at=now()
      WHERE owner_key='local' AND id=${input.itemId}
    `;

    if (task) {
      await tx`INSERT INTO scratch_conversions
        (id, source_item_id, source_kind, source_version, target_kind, target_id, task_created)
        VALUES (${crypto.randomUUID()}, ${input.itemId}, ${String(item.kind)},
          ${Number(item.version) + 1}, 'task', ${task.quest.id}, ${task.created})`;
      return { target: "task" as const, id: task.quest.id, undoable: true };
    }
    if (input.target === "review") {
      const review = await ensureMovementReviewForContentInTransaction(tx, {
        contentItemId: input.itemId,
      });
      const targetId = review.id;
      await tx`INSERT INTO scratch_conversions
        (id, source_item_id, source_kind, source_version, target_kind, target_id)
        VALUES (${crypto.randomUUID()}, ${input.itemId}, ${String(item.kind)},
          ${Number(item.version) + 1}, 'review', ${targetId})`;
      return { target: "review" as const, id: targetId, undoable: true };
    }
    await tx`INSERT INTO scratch_conversions
      (id, source_item_id, source_kind, source_version, target_kind, target_id)
      VALUES (${crypto.randomUUID()}, ${input.itemId}, ${String(item.kind)},
        ${Number(item.version) + 1}, 'note', ${input.itemId})`;
    return { target: "note" as const, id: input.itemId, undoable: true };
  });
}

export async function undoScratchConversion(input: {
  itemId: string;
  sourceVersion: number;
}) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const [receipt] = await tx`
      SELECT * FROM scratch_conversions
      WHERE owner_key='local' AND source_item_id=${input.itemId}
        AND source_version=${input.sourceVersion}
      FOR UPDATE
    `;
    if (!receipt)
      throw new WorkspaceError("This conversion can no longer be undone.", 409);
    const targetKind = String(receipt.target_kind);
    const [source] = await tx`
      SELECT id, kind, tags, status, version FROM content_items
      WHERE owner_key='local' AND id=${input.itemId} FOR UPDATE
    `;
    if (
      !source ||
      (source.status !== "active" &&
        !(targetKind === "task" && source.status === "archived")) ||
      Number(source.version) !== input.sourceVersion
    )
      throw new WorkspaceError(
        "This item changed. Undo is no longer available.",
        409,
      );
    const targetId = receipt.target_id ? String(receipt.target_id) : null;
    if (targetKind === "task" && targetId && receipt.task_created === true) {
      const [quest] = await tx`
        SELECT id FROM quests
        WHERE owner_key='local' AND id=${targetId} AND source_item_id=${input.itemId}
          AND status='ready' AND version=1 AND created_at=updated_at
          AND NOT EXISTS (SELECT 1 FROM weekly_quest_memberships w WHERE w.quest_id=quests.id)
          AND NOT EXISTS (SELECT 1 FROM quests child WHERE child.parent_quest_id=quests.id OR child.quest_group_id=quests.id)
        FOR UPDATE
      `;
      if (!quest)
        throw new WorkspaceError(
          "The task was edited or used. Undo is no longer available.",
          409,
        );
      await tx`DELETE FROM quests WHERE owner_key='local' AND id=${targetId}`;
    } else if (targetKind === "review") {
      const [review] = await tx`
        SELECT r.id FROM movement_review_items r
        WHERE r.owner_key='local' AND r.id=${targetId}
          AND r.content_item_id=${input.itemId} AND r.state='pending'
          AND NOT EXISTS (
            SELECT 1 FROM review_collection_members m
            WHERE m.item_id=r.content_item_id
              AND (m.decision <> 'pending' OR m.member_status <> 'active')
          )
        FOR UPDATE
      `;
      if (!review)
        throw new WorkspaceError(
          "The review was acted on. Undo is no longer available.",
          409,
        );
      await tx`DELETE FROM review_collection_members WHERE item_id=${input.itemId} AND decision='pending' AND member_status='active'`;
      await tx`DELETE FROM movement_review_items WHERE owner_key='local' AND id=${targetId}`;
    }
    await tx`
      UPDATE content_items
      SET kind=${String(receipt.source_kind)}, status='active', archived_at=NULL,
          tags=CASE WHEN tags @> ARRAY[${scratchTag}]::text[] THEN tags ELSE array_append(tags, ${scratchTag}) END,
          version=version+1, updated_at=now()
      WHERE owner_key='local' AND id=${input.itemId} AND version=${input.sourceVersion}
    `;
    await tx`DELETE FROM scratch_conversions WHERE owner_key='local' AND source_item_id=${input.itemId} AND source_version=${input.sourceVersion}`;
    return { id: input.itemId, version: input.sourceVersion + 1 };
  });
}
