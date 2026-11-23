import { coordinatorHttpHandlers } from "../../../../../../lib/coordinator-http";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  const { runId } = await params;
  return coordinatorHttpHandlers.preview(request, runId);
}
