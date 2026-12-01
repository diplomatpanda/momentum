import {
  isItemId,
  readBoundedJson,
  rejectCrossOriginWrite,
} from "../../../../lib/db/http";
import {
  OfflineEpochChanged,
  OfflineRestoreGenerationChanged,
  applyOfflineCommand,
  readOfflineCommand,
} from "../../../../lib/db/offline-mutations";
import { isFields } from "../../../../lib/offline-operation";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { payload, tooLarge } = await readBoundedJson(request, 8 * 1024 * 1024);
  if (tooLarge)
    return Response.json(
      { error: "Sync batch exceeds the request limit." },
      { status: 413 },
    );
  if (
    !isFields(payload) ||
    !isItemId(payload.epoch) ||
    !Array.isArray(payload.operations) ||
    payload.operations.length > 64
  )
    return Response.json(
      { error: "Provide a batch of up to 64 workspace operations." },
      { status: 400 },
    );
  const results = [];
  for (const raw of payload.operations) {
    const op = readOfflineCommand(raw);
    if (op) {
      try {
        results.push(await applyOfflineCommand(op, payload.epoch));
      } catch (error) {
        if (error instanceof OfflineEpochChanged)
          return Response.json(
            {
              error:
                "The workspace has been restored. Download its current state before syncing.",
              bootstrapRequired: true,
            },
            { status: 409, headers: { "Cache-Control": "no-store" } },
          );
        if (error instanceof OfflineRestoreGenerationChanged)
          return Response.json(
            {
              error:
                "The workspace has been restored. Review queued changes before retrying them.",
              restoreRequired: true,
              bootstrapRequired: true,
            },
            { status: 409, headers: { "Cache-Control": "no-store" } },
          );
        throw error;
      }
    } else
      results.push({
        requestId:
          isFields(raw) && typeof raw.requestId === "string"
            ? raw.requestId.slice(0, 64)
            : "",
        status: "blocked",
        message: "Unsupported or invalid offline operation.",
      });
  }
  return Response.json(
    { results },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
