import { readExactReviewSource } from "./_source";
import {
  getMovementReviewByContentId,
  getMovementReviewCounts,
  getMovementReviewItem,
  importMovementReview,
  listMovementReview,
} from "../../../../lib/db/movement-review";
import {
  isItemId,
  readBoundedJson,
  rejectCrossOriginWrite,
  workspaceMutationError,
  workspaceUnavailable,
} from "../../../../lib/db/http";
import { MAX_MOVEMENT_REVIEW_ENTRIES } from "../../../../lib/movement-review-import";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const state = params.get("state") ?? undefined;
  const itemId = params.get("item");
  if (
    (state && !["pending", "kept", "deferred", "deleted"].includes(state)) ||
    (itemId !== null && !isItemId(itemId))
  )
    return Response.json(
      { error: "Choose a valid Review lane or item." },
      { status: 400 },
    );
  try {
    const selected = itemId
      ? ((await getMovementReviewItem(itemId)) ??
        (await getMovementReviewByContentId(itemId)))
      : null;
    if (itemId && !selected)
      return Response.json(
        { error: "Review item not found." },
        { status: 404 },
      );
    const items = await listMovementReview({
      state: selected?.state ?? state,
      limit: 500,
    });
    // Keep the lane totals available for deep links and lane switches too, so
    // the archive never looks empty merely because the current lane is scoped.
    const counts = await getMovementReviewCounts();
    if (selected && !items.some(({ id }) => selected.id === id))
      items.push(selected);
    return Response.json(
      { items, counts },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return workspaceUnavailable();
  }
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { payload, tooLarge } = await readBoundedJson(request, 8192);
  const body = payload as {
    requestId?: unknown;
    sourceId?: unknown;
    sourceChecksum?: unknown;
    sourceVersion?: unknown;
  } | null;
  if (
    tooLarge ||
    !body ||
    !isItemId(body.requestId) ||
    typeof body.sourceId !== "string" ||
    typeof body.sourceChecksum !== "string" ||
    !/^[a-f0-9]{64}$/.test(body.sourceChecksum) ||
    body.sourceVersion !== 1
  )
    return Response.json(
      {
        error:
          "Provide the request ID and the previewed source ID, version, and checksum.",
      },
      { status: 400 },
    );

  try {
    const source = await readExactReviewSource(body.sourceId);
    if (!source)
      return Response.json(
        { error: "Review source not found." },
        { status: 404 },
      );
    if (
      body.sourceChecksum !== source.file.sha256 ||
      source.parsed.sourceChecksum !== body.sourceChecksum
    )
      return Response.json(
        { error: "Review source changed. Preview it again." },
        { status: 409 },
      );
    if (source.parsed.entries.length > MAX_MOVEMENT_REVIEW_ENTRIES)
      return Response.json(
        {
          error: `Review sources are limited to ${MAX_MOVEMENT_REVIEW_ENTRIES} entries.`,
        },
        { status: 413 },
      );
    const result = await importMovementReview({
      requestId: body.requestId,
      sourceId: source.file.id,
      sourcePath: source.file.path,
      sourceName: source.file.path.split(/[\\/]/).pop() ?? source.file.path,
      sourceText: source.text,
      sourceChecksum: body.sourceChecksum,
      sourceVersion: 1,
      entries: source.parsed.entries,
    });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
