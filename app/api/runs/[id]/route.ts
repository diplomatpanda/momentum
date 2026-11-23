import { getRunDetail } from "../../../../lib/db/runs";
import {
  getEnrichmentRunDetail,
  getRunKind,
} from "../../../../lib/db/enrichment-runs";
import { isItemId, workspaceUnavailable } from "../../../../lib/db/http";
import { getAssistantRunDetail } from "../../../../lib/db/assistant";
import { getLiveMovementDetail } from "../../../../lib/db/movement-live";
import { getUnsupportedRunDetail } from "../../../../lib/db/unsupported-runs";
import { movementModeForRun } from "../../../../lib/movement-contract";

export const dynamic = "force-dynamic";

export async function GET(
  _: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Simulation not found." }, { status: 404 });
  try {
    const kind = await getRunKind(id);
    if (kind === "library_enrichment") {
      const enrichment = await getEnrichmentRunDetail(id);
      return enrichment
        ? Response.json(enrichment, {
            headers: { "Cache-Control": "no-store" },
          })
        : Response.json({ error: "Run not found." }, { status: 404 });
    }
    if (kind === "assistant_guide" || movementModeForRun(kind)) {
      const assistant =
        kind === "assistant_guide"
          ? await getAssistantRunDetail(id)
          : await getLiveMovementDetail(id);
      return assistant
        ? Response.json(assistant, { headers: { "Cache-Control": "no-store" } })
        : Response.json({ error: "Run not found." }, { status: 404 });
    }
    if (kind === "unsupported") {
      const detail = await getUnsupportedRunDetail(id);
      return detail
        ? Response.json(detail, { headers: { "Cache-Control": "no-store" } })
        : Response.json({ error: "Run not found." }, { status: 404 });
    }
    const detail = await getRunDetail(id);
    return detail
      ? Response.json(detail, { headers: { "Cache-Control": "no-store" } })
      : Response.json({ error: "Simulation not found." }, { status: 404 });
  } catch {
    return workspaceUnavailable();
  }
}
