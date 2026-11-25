import {
  openVaultArchiveSource,
  loadVaultArchive,
  findVaultFile,
  isOpaqueVaultId,
} from "../../library/vault/_archive";
import { parseMovementReviewSource } from "../../../../lib/movement-review-import";

const MAX_REVIEW_SOURCE_BYTES = 4 * 1024 * 1024;

export async function readExactReviewSource(sourceId: string) {
  if (!isOpaqueVaultId(sourceId)) return null;
  const loaded = await loadVaultArchive();
  if (!loaded) return null;
  const file = findVaultFile(loaded.archive.files, sourceId);
  if (!file || !/\.(md|markdown)$/i.test(file.path)) return null;
  if (file.size > MAX_REVIEW_SOURCE_BYTES) return null;
  const handle = await openVaultArchiveSource(loaded.root, file);
  try {
    const chunks: Buffer[] = [];
    const buffer = Buffer.alloc(Math.min(64 * 1024, Math.max(file.size, 1)));
    let offset = 0;
    while (offset < file.size) {
      const result = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, file.size - offset),
        offset,
      );
      if (!result.bytesRead) break;
      chunks.push(Buffer.from(buffer.subarray(0, result.bytesRead)));
      offset += result.bytesRead;
    }
    if (offset !== file.size) return null;
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(Buffer.concat(chunks));
    return { file, text, parsed: parseMovementReviewSource(text) };
  } finally {
    await handle.close().catch(() => undefined);
  }
}
