import {
  CANONICAL_ASSET_OWNER,
  MAX_GALLERY_POSITION,
  reorderGallery,
  type GalleryExpectedRow,
  type GalleryNextOrder,
} from "../../../../../../lib/db/attachments";
import { validateSourceKey } from "../../../../../../lib/asset-storage";
import {
  isItemId,
  mutationEntityResponse,
  mutationError,
  mutationNotFound,
  readBoundedJson,
  rejectCrossOriginWrite,
} from "../../../../../../lib/db/http";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 128 * 1024;
const MAX_GALLERY_ROWS = 2_000;

type Context = { params: Promise<{ id: string }> };

function invalid(message: string) {
  return Response.json({ error: message }, { status: 400 });
}

function isExactKeys(value: object, keys: readonly string[]) {
  const actual = Object.keys(value).sort();
  return (
    actual.length === keys.length &&
    actual.every((key, index) => key === [...keys].sort()[index])
  );
}

function parseRows(payload: unknown): {
  expectedRows: GalleryExpectedRow[];
  nextOrder: GalleryNextOrder[];
} | null {
  if (
    !payload ||
    typeof payload !== "object" ||
    !isExactKeys(payload, ["expectedRows", "nextOrder"])
  )
    return null;
  const candidate = payload as {
    expectedRows?: unknown;
    nextOrder?: unknown;
  };
  if (
    !Array.isArray(candidate.expectedRows) ||
    !Array.isArray(candidate.nextOrder) ||
    candidate.expectedRows.length > MAX_GALLERY_ROWS ||
    candidate.nextOrder.length > MAX_GALLERY_ROWS ||
    candidate.expectedRows.length !== candidate.nextOrder.length
  )
    return null;
  const expectedRows: GalleryExpectedRow[] = [];
  const expectedIds = new Set<string>();
  const expectedPositions = new Set<number>();
  for (const row of candidate.expectedRows) {
    if (
      !row ||
      typeof row !== "object" ||
      !isExactKeys(row, ["id", "position", "sourceKey", "version"])
    )
      return null;
    const value = row as Record<string, unknown>;
    if (
      !isItemId(value.id) ||
      expectedIds.has(value.id) ||
      typeof value.sourceKey !== "string" ||
      value.sourceKey.length === 0 ||
      expectedPositions.has(value.position as number) ||
      !Number.isSafeInteger(value.position) ||
      (value.position as number) < 0 ||
      (value.position as number) > MAX_GALLERY_POSITION ||
      !Number.isSafeInteger(value.version) ||
      (value.version as number) < 1 ||
      (value.version as number) > MAX_GALLERY_POSITION
    )
      return null;
    try {
      validateSourceKey(value.sourceKey);
    } catch {
      return null;
    }
    expectedIds.add(value.id);
    expectedPositions.add(value.position as number);
    expectedRows.push({
      id: value.id,
      sourceKey: value.sourceKey,
      position: value.position as number,
      version: value.version as number,
    });
  }
  const nextOrder: GalleryNextOrder[] = [];
  const nextIds = new Set<string>();
  const nextPositions = new Set<number>();
  for (const row of candidate.nextOrder) {
    if (
      !row ||
      typeof row !== "object" ||
      !isExactKeys(row, ["id", "position"])
    )
      return null;
    const value = row as Record<string, unknown>;
    if (
      !isItemId(value.id) ||
      nextIds.has(value.id) ||
      !Number.isSafeInteger(value.position) ||
      (value.position as number) < 0 ||
      (value.position as number) > MAX_GALLERY_POSITION ||
      nextPositions.has(value.position as number)
    )
      return null;
    nextIds.add(value.id);
    nextPositions.add(value.position as number);
    nextOrder.push({ id: value.id, position: value.position as number });
  }
  if (
    expectedIds.size !== nextIds.size ||
    [...expectedIds].some((id) => !nextIds.has(id))
  )
    return null;
  return { expectedRows, nextOrder };
}

function publicAttachment(row: {
  id: string;
  contentItemId: string;
  sourceKey: string;
  originalReference: string;
  detectedMediaType: string;
  byteSize: number;
  position: number;
  caption: string | null;
  version: number;
}) {
  return {
    id: row.id,
    contentItemId: row.contentItemId,
    sourceKey: row.sourceKey,
    originalReference: row.originalReference,
    detectedMediaType: row.detectedMediaType,
    byteSize: row.byteSize,
    position: row.position,
    caption: row.caption,
    version: row.version,
  };
}

export async function PATCH(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    return invalid("Send a JSON gallery reorder.");

  const { id } = await context.params;
  if (!isItemId(id)) return mutationNotFound("Library item not found");
  const body = await readBoundedJson(request, MAX_BODY_BYTES);
  if (body.tooLarge) return invalid("Gallery reorder body is too large.");
  const rows = parseRows(body.payload);
  if (!rows) return invalid("Provide expectedRows and nextOrder.");

  try {
    const result = await reorderGallery({
      itemId: id,
      ownerKey: CANONICAL_ASSET_OWNER,
      expectedRows: rows.expectedRows,
      nextOrder: rows.nextOrder,
    });
    if (!result) return mutationNotFound("Library item not found");
    return mutationEntityResponse({
      key: "gallery",
      value: {
        attachments: result.attachments.map(publicAttachment),
        fingerprint: result.fingerprint,
      },
      conflict: result.conflict,
      conflictMessage: "The gallery changed. Review the current order.",
    });
  } catch (error) {
    return mutationError(error, "library");
  }
}
