import { submitGuide } from "../../../../lib/db/assistant";
import {
  rejectCrossOriginWrite,
  workspaceMutationError,
  workspaceUnavailable,
} from "../../../../lib/db/http";
import { readGuideInput } from "../../../../lib/movement-input";

export const dynamic = "force-dynamic";
export async function GET() {
  try {
    return Response.json(
      { preflight: null },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return workspaceUnavailable();
  }
}
export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  try {
    const input = readGuideInput(await request.json().catch(() => null));
    const result = await submitGuide(input);
    return Response.json(result, { status: result.created ? 201 : 200 });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
