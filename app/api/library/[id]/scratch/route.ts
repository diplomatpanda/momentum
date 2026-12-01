import {
  isItemId,
  readBoundedJson,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../../lib/db/http";
import { convertScratchItem } from "../../../../../lib/db/scratch";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await params;
  const { payload } = await readBoundedJson(request, 8192);
  const body = payload as { target?: unknown; version?: unknown } | null;
  const version = body?.version;
  const target = body?.target;
  if (
    !isItemId(id) ||
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    version > 2147483647 ||
    (target !== "task" && target !== "note" && target !== "review")
  )
    return Response.json(
      { error: "Choose Task, Note, or Review for a current Scratch item." },
      { status: 400 },
    );

  try {
    const result = await convertScratchItem({ itemId: id, version, target });
    return Response.json({
      ...result,
      sourceId: id,
      sourceVersion: version + 1,
    });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
