import {
  isItemId,
  readBoundedJson,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../../../lib/db/http";
import { undoScratchConversion } from "../../../../../../lib/db/scratch";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await params;
  const { payload } = await readBoundedJson(request, 4096);
  const version = (payload as { version?: unknown } | null)?.version;
  if (
    !isItemId(id) ||
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 2
  )
    return Response.json(
      { error: "Provide the current converted item version." },
      { status: 400 },
    );
  try {
    return Response.json({
      item: await undoScratchConversion({ itemId: id, sourceVersion: version }),
    });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
