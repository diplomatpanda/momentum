import {
  GeneratedPreviewValidationError,
  previewGeneratedCollection,
} from "../../../../../lib/db/generated-collection-preview";
import {
  isItemId,
  readBoundedJson,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../../lib/db/http";
import { GeneratedFilterValidationError } from "../../../../../lib/generated-filter";

export const dynamic = "force-dynamic";
const MAX_BODY_BYTES = 128 * 1024;

type Context = { params: Promise<{ id: string }> };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function POST(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Collection not found." }, { status: 404 });
  const body = await readBoundedJson(request, MAX_BODY_BYTES);
  if (body.tooLarge)
    return Response.json(
      { error: "Generated preview request is too large." },
      { status: 413 },
    );
  const payload = body.payload;
  const sourceNote = isRecord(payload) && payload.sourceNote;
  const selectedNote =
    isRecord(sourceNote) &&
    Object.keys(sourceNote).length === 2 &&
    isItemId(sourceNote.id) &&
    typeof sourceNote.version === "number" &&
    Number.isInteger(sourceNote.version) &&
    sourceNote.version > 0 &&
    sourceNote.version <= 2_147_483_647
      ? { id: sourceNote.id, version: sourceNote.version }
      : null;
  if (
    !isRecord(payload) ||
    !isRecord(payload.definition) ||
    Object.keys(payload).some(
      (key) => key !== "definition" && key !== "sourceNote",
    ) ||
    (Object.hasOwn(payload, "sourceNote") && !selectedNote)
  )
    return Response.json(
      {
        error: "Provide a generated rule and an optional current source note.",
      },
      { status: 400 },
    );
  try {
    const collection = { collectionId: id, definition: payload.definition };
    const result = await previewGeneratedCollection(
      selectedNote ? { ...collection, sourceNote: selectedNote } : collection,
    );
    return Response.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (
      error instanceof GeneratedPreviewValidationError ||
      error instanceof GeneratedFilterValidationError
    )
      return Response.json({ error: error.message }, { status: 400 });
    return workspaceMutationError(error);
  }
}
