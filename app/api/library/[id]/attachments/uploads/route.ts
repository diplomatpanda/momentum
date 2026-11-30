import { randomUUID } from "node:crypto";
import {
  ATTACHMENT_UPLOAD_CHUNK_BYTES,
  ATTACHMENT_UPLOAD_MAX_BYTES,
  validateAttachmentUploadMetadata,
} from "../../../../../../lib/attachment-upload-contract";
import { createOrGetAttachmentUploadSession } from "../../../../../../lib/db/attachment-upload-sessions";
import {
  isItemId,
  readBoundedJson,
  rejectCrossOriginWrite,
} from "../../../../../../lib/db/http";

export const dynamic = "force-dynamic";
const MAX_INIT_BYTES = 16 * 1024;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id: itemId } = await context.params;
  if (!isItemId(itemId))
    return Response.json({ error: "Library item not found." }, { status: 404 });
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim() !==
    "application/json"
  )
    return Response.json(
      { error: "Send upload metadata as JSON." },
      { status: 415 },
    );
  const { payload, tooLarge } = await readBoundedJson(request, MAX_INIT_BYTES);
  if (tooLarge)
    return Response.json(
      { error: "Upload metadata is too large." },
      { status: 413 },
    );
  const body =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? { ...(payload as Record<string, unknown>), itemId }
      : null;
  if (!validateAttachmentUploadMetadata(body))
    return Response.json(
      { error: "Invalid attachment upload metadata." },
      { status: 400 },
    );
  if (
    body.originalChecksumSha256 !== undefined &&
    (body.originalChecksumSha256 !== body.checksumSha256 ||
      body.originalByteSize !== body.byteSize)
  )
    return Response.json(
      { error: "Packed upload bytes must retain the exact original identity." },
      { status: 422 },
    );
  if (body.byteSize > ATTACHMENT_UPLOAD_MAX_BYTES)
    return Response.json(
      { error: "Attachment exceeds the 128 MiB limit." },
      { status: 413 },
    );
  try {
    const result = await createOrGetAttachmentUploadSession({
      id: randomUUID(),
      requestId: body.requestId,
      itemId,
      sourceKey: body.sourceKey,
      originalReference: body.originalReference,
      sourceMediaType: body.sourceMediaType,
      detectedMediaType: body.detectedMediaType,
      checksumSha256: body.checksumSha256,
      byteSize: body.byteSize,
      position: body.position,
      caption: body.caption,
    });
    return Response.json(
      {
        uploadId: result.session.id,
        requestId: result.session.requestId,
        offset: result.session.receivedBytes,
        chunkSize: ATTACHMENT_UPLOAD_CHUNK_BYTES,
        expiresAt: result.session.expiresAt.toISOString(),
      },
      {
        status: result.created ? 201 : 200,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Upload session could not be created.";
    return Response.json(
      { error: message },
      { status: message === "Library item not found." ? 404 : 400 },
    );
  }
}
