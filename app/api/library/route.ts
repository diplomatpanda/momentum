import {
  createContentItem,
  listContentItems,
  type ContentItemStatus,
} from "../../../lib/db/library";
import {
  isItemId,
  libraryUnavailable,
  readBoundedJson,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../lib/db/http";
import { withServerTiming } from "../../../lib/server-timing";
import { captureMovementReview } from "../../../lib/db/movement-review";
import { WorkspaceError } from "../../../lib/workspace";
import {
  CAPTURE_CONTEXT_MAX_BYTES,
  CAPTURE_REQUEST_MAX_BYTES,
  CAPTURE_TEXT_MAX_BYTES,
  utf8ByteLength,
} from "../../../lib/capture-contract";
import { normalizeTags, TagValidationError } from "../../../lib/tags";
import { scratchTag } from "../../../lib/library-kinds";
import {
  isLibraryNoteSubtype,
  type LibraryNoteSubtype,
} from "../../../lib/library-note";
import { getDb } from "../../../lib/db/client";
import {
  restoreGenerationMismatch,
  restoreRequiredResponse,
} from "../../../lib/db/restore-boundary";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const query = params.get("q") ?? undefined;
    const requestedStatus = params.get("status") ?? "active";
    if (requestedStatus !== "active" && requestedStatus !== "archived")
      return Response.json(
        { error: "Status must be active or archived." },
        { status: 400 },
      );
    return Response.json(
      {
        items: await listContentItems(
          query,
          requestedStatus as ContentItemStatus,
        ),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return libraryUnavailable();
  }
}

export async function POST(request: Request) {
  return withServerTiming("capture", () => capture(request));
}

async function capture(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  try {
    const { sql } = getDb();
    if (await restoreGenerationMismatch(sql, request))
      return restoreRequiredResponse();
  } catch {
    return libraryUnavailable();
  }
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    return Response.json({ error: "Send a JSON capture." }, { status: 415 });
  const { payload, tooLarge } = await readBoundedJson(
    request,
    CAPTURE_REQUEST_MAX_BYTES,
  );
  const captureTextBytes =
    payload &&
    typeof payload === "object" &&
    "text" in payload &&
    typeof payload.text === "string"
      ? utf8ByteLength(payload.text)
      : 0;
  const captureContextBytes =
    payload &&
    typeof payload === "object" &&
    "context" in payload &&
    typeof payload.context === "string"
      ? utf8ByteLength(payload.context)
      : 0;
  if (tooLarge)
    return Response.json(
      { error: "Capture payload exceeds the 128 KiB request limit." },
      { status: 413 },
    );
  if (captureTextBytes > CAPTURE_TEXT_MAX_BYTES)
    return Response.json(
      { error: "Capture text exceeds the 64 KiB limit." },
      { status: 413 },
    );
  if (captureContextBytes > CAPTURE_CONTEXT_MAX_BYTES)
    return Response.json(
      { error: "Capture context exceeds the 16 KiB limit." },
      { status: 413 },
    );
  const body = payload as Record<string, unknown> | null;
  if (
    !body ||
    !isItemId(body.requestId) ||
    typeof body.text !== "string" ||
    !body.text.trim() ||
    (body.kind !== undefined &&
      body.kind !== "Review" &&
      body.kind !== "Scratch") ||
    (body.tags !== undefined &&
      (!Array.isArray(body.tags) ||
        body.tags.some((tag) => typeof tag !== "string"))) ||
    (body.noteSubtype !== undefined && typeof body.noteSubtype !== "string") ||
    (body.noteSubtypes !== undefined &&
      (!Array.isArray(body.noteSubtypes) ||
        body.noteSubtypes.some((subtype) => typeof subtype !== "string"))) ||
    (body.context !== undefined && typeof body.context !== "string") ||
    body.text.includes("\0") ||
    (typeof body.context === "string" && body.context.includes("\0"))
  )
    return Response.json(
      {
        error: "Provide a request ID, capture text and optional text context.",
      },
      { status: 400 },
    );
  try {
    const scratch = body.kind === "Scratch";
    let tags: string[] | undefined;
    if (body.tags !== undefined || scratch) {
      try {
        tags = normalizeTags([
          ...(Array.isArray(body.tags) ? body.tags : []),
          ...(scratch ? [scratchTag] : []),
        ]);
      } catch (error) {
        if (error instanceof TagValidationError)
          return Response.json({ error: error.message }, { status: 400 });
        throw error;
      }
    }
    const noteSubtype =
      body.noteSubtype === undefined
        ? undefined
        : isLibraryNoteSubtype(body.noteSubtype)
          ? (body.noteSubtype as LibraryNoteSubtype)
          : null;
    if (body.noteSubtype !== undefined && !noteSubtype)
      return Response.json(
        { error: "Invalid Library Note subtype." },
        { status: 400 },
      );
    const noteSubtypes =
      body.noteSubtypes === undefined
        ? undefined
        : body.noteSubtypes.every(isLibraryNoteSubtype)
          ? (Array.from(new Set(body.noteSubtypes)) as LibraryNoteSubtype[])
          : null;
    if (body.noteSubtypes !== undefined && !noteSubtypes)
      return Response.json(
        { error: "Invalid Library Note subtype." },
        { status: 400 },
      );
    const input = {
      text: body.text,
      context: body.context as string | undefined,
      tags,
      ...(noteSubtype ? { noteSubtype } : {}),
      ...(noteSubtypes ? { noteSubtypes } : {}),
      requestId: body.requestId,
    };
    const saved =
      body.kind === "Review"
        ? await captureMovementReview(input)
        : await createContentItem(input);
    if (!saved || (scratch && !saved.item.tags.includes(scratchTag)))
      return Response.json(
        {
          error:
            "This request ID was already used for a different or undone capture.",
        },
        { status: 409 },
      );
    return Response.json(
      { item: saved.item },
      { status: saved.created ? 201 : 200 },
    );
  } catch (error) {
    return error instanceof WorkspaceError
      ? workspaceMutationError(error)
      : libraryUnavailable();
  }
}
