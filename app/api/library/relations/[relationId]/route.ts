import { isItemId, libraryUnavailable } from "../../../../../lib/db/http";
import { getNoteRelationContext } from "../../../../../lib/db/note-relations";

export const dynamic = "force-dynamic";

export async function GET(
  _: Request,
  context: { params: Promise<{ relationId: string }> },
) {
  const relationId = (await context.params).relationId;
  if (!isItemId(relationId))
    return Response.json({ error: "Note relation not found" }, { status: 404 });
  try {
    const result = await getNoteRelationContext(relationId);
    if (!result)
      return Response.json(
        { error: "Note relation not found" },
        { status: 404 },
      );
    return Response.json({
      relation: result.relation,
      source: result.source,
      sourceContext: result.sourceContext,
      sourceStatus: result.sourceStatus,
      target: result.target,
      candidates: result.candidates,
      targetContext: result.targetContext,
    });
  } catch {
    return libraryUnavailable();
  }
}
