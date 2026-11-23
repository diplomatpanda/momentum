import {
  CANONICAL_ASSET_OWNER,
  getContentItemAttachment,
} from "../../../../../../lib/db/attachments";
import { isItemId } from "../../../../../../lib/db/http";
import {
  AssetStorageError,
  detectMediaType,
  isSafeInlineMediaType,
  readPublishedAsset,
} from "../../../../../../lib/asset-storage";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; attachmentId: string }> };

export async function GET(_: Request, context: Context) {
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
    const bytes = await readPublishedAsset(attachment.checksumSha256);
    if (
      bytes.byteLength !== attachment.byteSize ||
      detectMediaType(bytes) !== attachment.detectedMediaType
    )
      return Response.json(
        { error: "Asset bytes are unavailable." },
        { status: 404 },
      );
    const inline = isSafeInlineMediaType(attachment.detectedMediaType);
    const contentType = inline
      ? attachment.detectedMediaType
      : "application/octet-stream";
    return new Response(bytes, {
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(bytes.byteLength),
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${attachment.checksumSha256}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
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
