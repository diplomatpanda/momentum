import {
  CANONICAL_ASSET_OWNER,
  MAX_ATTACHMENT_VERSION,
  getContentItemAttachment,
  updateContentItemAttachment,
} from "../../../../../../lib/db/attachments";
import {
  isItemId,
  mutationEntityResponse,
  mutationError,
  mutationNotFound,
  readBoundedJson,
  rejectCrossOriginWrite,
} from "../../../../../../lib/db/http";
import {
  AssetStorageError,
  closeVerifiedAsset,
  isSafeInlineMediaType,
  openPublishedAsset,
  streamVerifiedAsset,
} from "../../../../../../lib/asset-storage";
import {
  readManagedImage,
  type ImageStorageFormat,
} from "../../../../../../lib/image-storage";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; attachmentId: string }> };

export async function GET(request: Request, context: Context) {
  const { id, attachmentId } = await context.params;
  if (!isItemId(id) || !isItemId(attachmentId))
    return Response.json({ error: "Attachment not found." }, { status: 404 });
  try {
    // The owner-safe DAL join intentionally includes archived parent items.
    const attachment = await getContentItemAttachment(
      id,
      attachmentId,
      CANONICAL_ASSET_OWNER,
    );
    if (!attachment)
      return Response.json({ error: "Attachment not found." }, { status: 404 });
    const inline = isSafeInlineMediaType(attachment.detectedMediaType);
    const contentType = inline
      ? attachment.detectedMediaType
      : "application/octet-stream";
    const headers = {
      "Content-Type": contentType,
      "Content-Length": String(attachment.byteSize),
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${attachment.checksumSha256}"`,
      "Cache-Control": "private, no-store, no-transform",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    };
    if (attachment.storageFormat !== "raw") {
      const bytes = await readManagedImage({
        originalChecksumSha256: attachment.checksumSha256,
        originalByteSize: attachment.byteSize,
        originalMediaType: attachment.detectedMediaType,
        storageFormat: attachment.storageFormat as ImageStorageFormat,
        storedChecksumSha256: attachment.storedChecksumSha256,
        storedByteSize: attachment.storedByteSize,
      });
      if (request.method === "HEAD") return new Response(null, { headers });
      return new Response(new Uint8Array(bytes), { headers });
    }
    const asset = await openPublishedAsset(
      attachment.checksumSha256,
      attachment.byteSize,
      attachment.detectedMediaType,
      request.signal,
    );
    if (request.method === "HEAD") {
      await closeVerifiedAsset(asset);
      return new Response(null, { headers });
    }
    return new Response(streamVerifiedAsset(asset, request.signal), {
      headers,
    });
  } catch (error) {
    if (
      error instanceof AssetStorageError &&
      error.code === "asset-root-missing"
    )
      return Response.json(
        { error: "Asset delivery is unavailable." },
        { status: 503 },
      );
    if (
      error instanceof AssetStorageError &&
      [
        "asset-missing",
        "asset-invalid-blob",
        "asset-checksum-mismatch",
      ].includes(error.code)
    )
      return Response.json(
        { error: "Asset bytes are unavailable." },
        { status: 404 },
      );
    return Response.json(
      { error: "Asset delivery is unavailable." },
      { status: 503 },
    );
  }
}

const MAX_CAPTION_LENGTH = 500;
const MAX_CAPTION_BODY_BYTES = 4096;

export async function PATCH(request: Request, context: Context) {
  const rejected = rejectCrossOriginWrite(request);
  if (rejected) return rejected;

  const { id, attachmentId } = await context.params;
  if (!isItemId(id) || !isItemId(attachmentId))
    return mutationNotFound("Attachment unavailable for editing.");

  if (
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  )
    return Response.json(
      { error: "Send a JSON caption update." },
      { status: 400 },
    );

  const { payload, tooLarge } = await readBoundedJson(
    request,
    MAX_CAPTION_BODY_BYTES,
  );
  if (tooLarge)
    return Response.json(
      { error: "Caption update is too large." },
      { status: 413 },
    );

  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload) ||
    Object.keys(payload).length !== 2 ||
    !("version" in payload) ||
    !("caption" in payload)
  )
    return Response.json({ error: "Invalid caption update." }, { status: 400 });

  const { version, caption } = payload;
  if (
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    version > MAX_ATTACHMENT_VERSION ||
    (caption !== null &&
      (typeof caption !== "string" ||
        caption.length > MAX_CAPTION_LENGTH ||
        caption.includes("\0")))
  )
    return Response.json(
      { error: "Invalid caption or version." },
      { status: 400 },
    );

  try {
    const result = await updateContentItemAttachment({
      itemId: id,
      attachmentId,
      ownerKey: CANONICAL_ASSET_OWNER,
      version,
      caption: caption === "" ? null : caption,
    });
    if (!result) return mutationNotFound("Attachment unavailable for editing.");
    const {
      id: savedId,
      contentItemId,
      caption: savedCaption,
      version: savedVersion,
    } = result.attachment;
    return mutationEntityResponse({
      key: "attachment",
      value: {
        id: savedId,
        contentItemId,
        caption: savedCaption,
        version: savedVersion,
      },
      conflict: result.conflict,
      conflictMessage:
        "The attachment changed. Review its current caption before saving again.",
      reason:
        version === MAX_ATTACHMENT_VERSION &&
        savedVersion === MAX_ATTACHMENT_VERSION
          ? "This attachment has reached its version limit."
          : undefined,
    });
  } catch (error) {
    return mutationError(error, "library");
  }
}
