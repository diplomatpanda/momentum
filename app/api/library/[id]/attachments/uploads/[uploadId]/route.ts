import {
  ATTACHMENT_UPLOAD_MAX_BYTES,
  isSha256,
} from "../../../../../../../lib/attachment-upload-contract";
import {
  advanceAttachmentUploadSession,
  getAttachmentUploadSession,
  markAttachmentUploadSession,
} from "../../../../../../../lib/db/attachment-upload-sessions";
import {
  isItemId,
  rejectCrossOriginWrite,
} from "../../../../../../../lib/db/http";
import {
  appendUploadChunk,
  MAX_CHUNK_BYTES,
} from "../../../../../../../lib/managed-asset-writer";
import {
  checksumForBytes,
  detectMediaType,
  stagingNameForChecksum,
} from "../../../../../../../lib/asset-storage";
import { gunzipSync } from "node:zlib";
import {
  CANONICAL_ASSET_OWNER,
  createContentItemAttachment,
  getContentItemAttachmentBySourceKey,
  markManagedImageBlobPublished,
  stageAssetBlob,
} from "../../../../../../../lib/db/attachments";
import {
  publishThroughManagedWriter,
  readUploadBytes,
} from "../../../../../../../lib/managed-asset-writer";

export const dynamic = "force-dynamic";

async function boundedBytes(request: Request, maxBytes: number) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    length += next.value.byteLength;
    if (length > maxBytes) {
      await reader.cancel();
      throw new Error("Upload chunk is too large.");
    }
    chunks.push(next.value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function contentRange(value: string | null) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(value ?? "");
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (
    ![start, end, total].every(Number.isSafeInteger) ||
    start < 0 ||
    end < start ||
    total < 1
  )
    return null;
  return { start, end, total };
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; uploadId: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id: itemId, uploadId } = await context.params;
  if (!isItemId(itemId) || !isItemId(uploadId))
    return Response.json(
      { error: "Upload session not found." },
      { status: 404 },
    );
  const session = await getAttachmentUploadSession(uploadId);
  if (!session || session.contentItemId !== itemId)
    return Response.json(
      { error: "Upload session not found." },
      { status: 404 },
    );
  if (session.state !== "open" || session.expiresAt.getTime() <= Date.now())
    return Response.json(
      {
        error: "Upload session is no longer writable.",
        offset: session.receivedBytes,
      },
      { status: 409 },
    );
  const range = contentRange(request.headers.get("content-range"));
  if (
    !range ||
    range.total !== session.byteSize ||
    range.start !== session.receivedBytes ||
    range.end - range.start + 1 > MAX_CHUNK_BYTES
  )
    return Response.json(
      {
        error: "Content-Range does not match the next upload offset.",
        offset: session.receivedBytes,
      },
      { status: 409 },
    );
  const checksum = request.headers.get("x-upload-checksum");
  if (!isSha256(checksum) || checksum !== session.checksumSha256)
    return Response.json(
      { error: "Upload checksum is invalid." },
      { status: 400 },
    );
  let bytes: Uint8Array;
  try {
    bytes = await boundedBytes(
      request,
      Math.min(MAX_CHUNK_BYTES, ATTACHMENT_UPLOAD_MAX_BYTES),
    );
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Upload chunk is invalid.",
      },
      { status: 413 },
    );
  }
  if (bytes.byteLength !== range.end - range.start + 1 || bytes.byteLength < 1)
    return Response.json(
      { error: "Upload chunk length does not match Content-Range." },
      { status: 400 },
    );
  try {
    const nextOffset = await appendUploadChunk(uploadId, bytes, range.start);
    const saved = await advanceAttachmentUploadSession({
      id: uploadId,
      expectedOffset: range.start,
      nextOffset,
    });
    if (!saved) {
      const current = await getAttachmentUploadSession(uploadId);
      return Response.json(
        {
          error: "Upload offset changed; retry from the returned offset.",
          offset: current?.receivedBytes ?? range.start,
        },
        { status: 409 },
      );
    }
    return Response.json(
      { offset: saved.receivedBytes },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Upload chunk could not be stored.",
      },
      { status: 409 },
    );
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; uploadId: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id: itemId, uploadId } = await context.params;
  if (!isItemId(itemId) || !isItemId(uploadId))
    return Response.json(
      { error: "Upload session not found." },
      { status: 404 },
    );
  const session = await getAttachmentUploadSession(uploadId);
  if (!session || session.contentItemId !== itemId)
    return Response.json(
      { error: "Upload session not found." },
      { status: 404 },
    );
  if (session.receivedBytes !== session.byteSize)
    return Response.json(
      { error: "Upload is incomplete.", offset: session.receivedBytes },
      { status: 409 },
    );
  const body = (await request.json().catch(() => null)) as {
    checksumSha256?: unknown;
  } | null;
  if (!body || body.checksumSha256 !== session.checksumSha256)
    return Response.json(
      { error: "Upload checksum is invalid." },
      { status: 400 },
    );
  if (session.state === "published") {
    const attachment = await getContentItemAttachmentBySourceKey(
      itemId,
      session.sourceKey,
    );
    if (!attachment)
      return Response.json(
        { error: "Published attachment receipt is unavailable." },
        { status: 503 },
      );
    return Response.json(
      { requestId: session.requestId, attachment },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  try {
    const wireBytes = await readUploadBytes(uploadId, session.byteSize);
    if (checksumForBytes(wireBytes) !== session.checksumSha256)
      return Response.json(
        { error: "Upload bytes failed checksum verification." },
        { status: 422 },
      );
    const bytes =
      session.wireEncoding === "gzip" ? gunzipSync(wireBytes) : wireBytes;
    if (
      bytes.byteLength !== session.originalByteSize ||
      checksumForBytes(bytes) !== session.originalChecksumSha256
    )
      return Response.json(
        { error: "Original bytes failed independent checksum verification." },
        { status: 422 },
      );
    const detected = detectMediaType(bytes);
    if (detected !== session.detectedMediaType)
      return Response.json(
        { error: "Upload media type does not match metadata." },
        { status: 422 },
      );
    await markAttachmentUploadSession(uploadId, "publishing");
    await stageAssetBlob({
      checksumSha256: session.originalChecksumSha256,
      byteSize: session.originalByteSize,
      stagingName: stagingNameForChecksum(session.originalChecksumSha256),
      ownerKey: CANONICAL_ASSET_OWNER,
    });
    const representation = await publishThroughManagedWriter({
      uploadId,
      bytes,
      checksumSha256: session.originalChecksumSha256,
      mediaType: session.detectedMediaType,
    });
    await markManagedImageBlobPublished(representation, CANONICAL_ASSET_OWNER);
    const attachment = await createContentItemAttachment({
      itemId,
      sourceKey: session.sourceKey,
      originalReference: session.originalReference,
      sourceMediaType: session.sourceMediaType,
      detectedMediaType: session.detectedMediaType,
      checksumSha256: session.originalChecksumSha256,
      byteSize: session.originalByteSize,
      position: session.position,
      caption: session.caption,
    });
    await markAttachmentUploadSession(uploadId, "published");
    return Response.json(
      {
        requestId: session.requestId,
        attachment: {
          id: attachment.id,
          contentItemId: attachment.contentItemId,
          sourceKey: attachment.sourceKey,
          originalReference: attachment.originalReference,
          detectedMediaType: attachment.detectedMediaType,
          byteSize: attachment.byteSize,
          position: attachment.position,
          caption: attachment.caption,
          version: attachment.version,
        },
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    await markAttachmentUploadSession(uploadId, "failed").catch(
      () => undefined,
    );
    return Response.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Attachment could not be published.",
      },
      { status: 503 },
    );
  }
}
