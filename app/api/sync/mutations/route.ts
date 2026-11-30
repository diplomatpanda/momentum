import {
  readBoundedJson,
  rejectCrossOriginWrite,
} from "../../../../lib/db/http";
import {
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
    if (op) results.push(await applyOfflineCommand(op));
    else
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
