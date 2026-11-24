import { coordinatorHttpHandlers } from "../../../../../lib/coordinator-http";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  const { runId } = await params;
  return coordinatorHttpHandlers.get(request, runId);
}
