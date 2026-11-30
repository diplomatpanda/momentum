import {
  isItemId,
  libraryUnavailable,
  readBoundedJson,
  rejectCrossOriginWrite,
} from "../../../../../lib/db/http";
import {
  getNoteRelationContext,
  NoteRelationConflictError,
  NoteRelationInputError,
  updateNoteRelationTarget,
} from "../../../../../lib/db/note-relations";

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

export async function POST(
  request: Request,
  context: { params: Promise<{ relationId: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const relationId = (await context.params).relationId;
  const { payload, tooLarge } = await readBoundedJson(request, 4096);
  const body = payload as {
    action?: unknown;
    version?: unknown;
    targetItemId?: unknown;
  } | null;
  if (
    tooLarge ||
    !isItemId(relationId) ||
    (body?.action !== "resolve" && body?.action !== "restore") ||
    !Number.isSafeInteger(body?.version) ||
    Number(body?.version) < 1 ||
    (body.action === "resolve" && !isItemId(body.targetItemId))
  )
    return Response.json(
      { error: "Provide a relation version and a valid resolution action." },
      { status: 400 },
    );
  try {
    const targetItemId =
      typeof body.targetItemId === "string" ? body.targetItemId : undefined;
    const relation = await updateNoteRelationTarget({
      relationId,
      expectedVersion: Number(body.version),
      action: body.action,
      ...(body.action === "resolve" ? { targetItemId } : {}),
    });
    return Response.json({ relation });
  } catch (error) {
    if (error instanceof NoteRelationConflictError)
      return Response.json({ error: error.message }, { status: 409 });
    if (error instanceof NoteRelationInputError)
      return Response.json({ error: error.message }, { status: 400 });
    return libraryUnavailable();
  }
}
