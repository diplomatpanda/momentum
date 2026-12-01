import {
  isItemId,
  libraryUnavailable,
  mutationEntityResponse,
  mutationError,
  mutationNotFound,
  readJsonBody,
  rejectCrossOriginWrite,
} from "../../../../lib/db/http";
import {
  archiveContentItem,
  getContentItem,
  setContentItemStatus,
  updateContentItem,
} from "../../../../lib/db/library";
import { normalizeTags, TagValidationError } from "../../../../lib/tags";
import {
  normalizeReviewPriority,
  normalizeReviewStage,
} from "../../../../lib/review-properties";
import {
  isLibraryNoteSubtype,
  type LibraryNoteSubtype,
} from "../../../../lib/library-note";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(_: Request, context: Context) {
  try {
    const id = (await context.params).id;
    if (!isItemId(id))
      return Response.json(
        { error: "Library item not found" },
        { status: 404 },
      );
    const item = await getContentItem(id, "all");
    return item
      ? Response.json({ item })
      : Response.json({ error: "Library item not found" }, { status: 404 });
  } catch {
    return libraryUnavailable();
  }
}

function invalid(message: string) {
  return Response.json({ error: message }, { status: 400 });
}

export async function PATCH(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    return invalid("Send a JSON library update.");
  const payload = await readJsonBody(request, 8 * 1024 * 1024);
  if (payload instanceof Response) return payload;
  const id = (await context.params).id;
  if (!isItemId(id)) return mutationNotFound("Library item not found");
  if (!payload || !Number.isInteger(payload.version) || payload.version < 1)
    return invalid("Provide the current integer item version.");

  try {
    if (payload.status !== undefined) {
      if (
        (payload.status !== "active" && payload.status !== "archived") ||
        Object.keys(payload).some((key) => !["version", "status"].includes(key))
      )
        return invalid("Provide a valid status update.");
      const result = await setContentItemStatus(
        id,
        payload.version,
        payload.status,
      );
      if (!result) return mutationNotFound("Library item not found");
      return mutationEntityResponse({
        key: "item",
        value: result.item,
        conflict: result.conflict,
        conflictMessage: "This library item changed.",
        reason: result.reason,
      });
    }

    if (
      typeof payload.title !== "string" ||
      !payload.title.trim() ||
      payload.title.length > 200 ||
      !Object.prototype.hasOwnProperty.call(payload, "context") ||
      (payload.context !== null && typeof payload.context !== "string") ||
      (payload.body !== undefined && typeof payload.body !== "string") ||
      (payload.noteSubtype !== undefined &&
        !isLibraryNoteSubtype(payload.noteSubtype)) ||
      (payload.noteSubtypes !== undefined &&
        (!Array.isArray(payload.noteSubtypes) ||
          payload.noteSubtypes.length > 5 ||
          !payload.noteSubtypes.every(isLibraryNoteSubtype)))
    )
      return invalid(
        "Provide a title, body when changing notes, and text context or null.",
      );
    if (
      payload.title.includes("\0") ||
      payload.body?.includes("\0") ||
      payload.context?.includes("\0")
    )
      return invalid("Library fields cannot contain null bytes.");
    let tags: string[] | undefined;
    if (Object.prototype.hasOwnProperty.call(payload, "tags")) {
      try {
        tags = normalizeTags(payload.tags);
      } catch (error) {
        if (error instanceof TagValidationError) return invalid(error.message);
        throw error;
      }
    }
    if (payload.body !== undefined) {
      const current = await getContentItem(id, "all");
      if (!current) return mutationNotFound("Library item not found");
      if (current.kind === "Link" && payload.body !== current.body)
        return invalid("A captured link URL cannot be replaced.");
    }
    let reviewStage: string | null | undefined;
    let reviewPriority: number | null | undefined;
    try {
      if (Object.hasOwn(payload, "reviewStage"))
        reviewStage = normalizeReviewStage(payload.reviewStage);
      if (Object.hasOwn(payload, "reviewPriority"))
        reviewPriority = normalizeReviewPriority(payload.reviewPriority);
    } catch (error) {
      return invalid(
        error instanceof Error ? error.message : "Invalid review properties.",
      );
    }
    const result = await updateContentItem(id, {
      version: payload.version,
      title: payload.title.trim(),
      body: payload.body,
      context: payload.context,
      tags,
      reviewStage,
      reviewPriority,
      ...(payload.noteSubtype !== undefined
        ? { noteSubtype: payload.noteSubtype as LibraryNoteSubtype }
        : {}),
      ...(payload.noteSubtypes !== undefined
        ? { noteSubtypes: payload.noteSubtypes as LibraryNoteSubtype[] }
        : {}),
    });
    if (!result) return mutationNotFound("Library item not found");
    return mutationEntityResponse({
      key: "item",
      value: result.item,
      conflict: result.conflict,
      conflictMessage: "This library item changed.",
      reason: result.reason,
    });
  } catch (error) {
    return mutationError(error, "library");
  }
}

export async function DELETE(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  try {
    const id = (await context.params).id;
    if (!isItemId(id)) return mutationNotFound("Library item not found");
    let version: unknown;
    if (
      request.headers.get("content-type")?.split(";")[0].trim() ===
      "application/json"
    ) {
      const payload = await readJsonBody(request, 8 * 1024 * 1024);
      if (payload instanceof Response) return payload;
      if (
        payload === null ||
        (payload.version !== undefined && !Number.isInteger(payload.version))
      )
        return invalid("Provide an optional integer item version.");
      version = payload.version;
    }
    if (version !== undefined) {
      const result = await setContentItemStatus(
        id,
        version as number,
        "archived",
      );
      if (!result) return mutationNotFound("Library item not found");
      return mutationEntityResponse({
        key: "item",
        value: result.item,
        conflict: result.conflict,
        conflictMessage: "This library item changed.",
        reason: result.reason,
      });
    }
    const item = await archiveContentItem(id);
    return item
      ? Response.json({ item })
      : mutationNotFound("Library item not found");
  } catch (error) {
    return mutationError(error, "library");
  }
}
