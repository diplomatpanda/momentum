import { getGuidePreflight } from "../../../../../lib/db/assistant";
import {
  rejectCrossOriginWrite,
  workspaceUnavailable,
} from "../../../../../lib/db/http";
import { readGuideInput } from "../../../../../lib/movement-input";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  try {
    return Response.json(
      {
        preflight: await getGuidePreflight(
          readGuideInput(await request.json().catch(() => null)),
        ),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return error instanceof Error &&
      /Provide|Select|Selected/.test(error.message)
      ? Response.json({ error: error.message }, { status: 400 })
      : workspaceUnavailable();
  }
}
