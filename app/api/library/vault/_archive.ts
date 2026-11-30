import path from "node:path";
import type { FileHandle } from "node:fs/promises";
import { assetRoot } from "../../../../lib/asset-storage";
import {
  openVaultArchiveSource,
  readVaultArchive,
  type VaultArchiveFile,
} from "../../../../scripts/vault/archive-store.mjs";
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../../../../lib/db/client";
import { contentItems } from "../../../../lib/db/schema";

export { openVaultArchiveSource };

export const VAULT_PAGE_SIZE = 24;
export const VAULT_PREVIEW_BYTES = 64 * 1024;

const TEXT_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".text",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".conf",
  ".log",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".css",
  ".xml",
]);

export type VaultListItem = {
  id: string;
  path: string;
  name: string;
  size: number;
  family: string;
  libraryId?: string;
  libraryUrl?: string;
  detailUrl: string;
  downloadUrl: string;
  previewAvailable: boolean;
};

export type VaultDetail = VaultListItem & {
  preview: { kind: "text"; text: string; truncated: boolean } | null;
};

export function vaultRoot() {
  const root = assetRoot();
  return root ? path.join(root, "vault-source-copy") : null;
}

export async function loadVaultArchive() {
  const root = vaultRoot();
  if (!root) return null;
  const archive = await readVaultArchive(root);
  return archive ? { root, archive } : null;
}

export function previewAvailable(file: VaultArchiveFile) {
  return TEXT_EXTENSIONS.has(path.extname(file.path).toLowerCase());
}

export async function readableLibraryIds(ids: string[]) {
  const validIds = ids.filter((id) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      id,
    ),
  );
  if (!validIds.length) return new Set<string>();
  try {
    const { db } = getDb();
    const rows = await db
      .select({ id: contentItems.id })
      .from(contentItems)
      .where(
        and(
          inArray(contentItems.id, validIds),
          eq(contentItems.ownerKey, "local"),
          eq(contentItems.status, "active"),
        ),
      );
    return new Set(rows.map((row) => row.id));
  } catch {
    return new Set<string>();
  }
}

export function publicFile(
  file: VaultArchiveFile,
  readableIds: ReadonlySet<string>,
): VaultListItem {
  const id = encodeURIComponent(file.id);
  const libraryId =
    typeof file.libraryId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      file.libraryId,
    )
      ? file.libraryId
      : undefined;
  return {
    id: file.id,
    path: file.path,
    name: path.basename(file.path),
    size: file.size,
    family: file.family,
    ...(libraryId && readableIds.has(libraryId)
      ? {
          libraryId,
          libraryUrl: `/library/${encodeURIComponent(libraryId)}`,
        }
      : {}),
    detailUrl: `/library/vault/${id}`,
    downloadUrl: `/api/library/vault/${id}/download`,
    previewAvailable: previewAvailable(file),
  };
}

export async function readTextPreview(
  root: string,
  file: VaultArchiveFile,
): Promise<{ text: string; truncated: boolean } | null> {
  if (!previewAvailable(file)) return null;
  const handle = await openVaultArchiveSource(root, file);
  try {
    const buffer = Buffer.alloc(VAULT_PREVIEW_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, 0);
    const truncated = bytesRead > VAULT_PREVIEW_BYTES;
    const text = buffer
      .subarray(0, Math.min(bytesRead, VAULT_PREVIEW_BYTES))
      .toString("utf8");
    return { text, truncated };
  } finally {
    await handle.close();
  }
}

export function findVaultFile(
  files: VaultArchiveFile[],
  id: string,
): VaultArchiveFile | undefined {
  return files.find((file) => file.id === id);
}

export function isOpaqueVaultId(value: string) {
  return (
    value !== "." && value !== ".." && /^[A-Za-z0-9._~-]{1,200}$/.test(value)
  );
}

export function fileStream(handle: FileHandle, size: number) {
  let offset = 0;
  let closed = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (closed) return;
      const chunk = Buffer.alloc(
        Math.min(64 * 1024, Math.max(size - offset, 0)),
      );
      if (!chunk.byteLength) {
        closed = true;
        await handle.close();
        controller.close();
        return;
      }
      try {
        const { bytesRead } = await handle.read(
          chunk,
          0,
          chunk.byteLength,
          offset,
        );
        offset += bytesRead;
        if (!bytesRead) {
          closed = true;
          await handle.close();
          controller.close();
          return;
        }
        controller.enqueue(chunk.subarray(0, bytesRead));
        if (offset >= size) {
          closed = true;
          await handle.close();
          controller.close();
        }
      } catch (error) {
        closed = true;
        await handle.close().catch(() => undefined);
        controller.error(error);
      }
    },
    async cancel() {
      if (!closed) {
        closed = true;
        await handle.close().catch(() => undefined);
      }
    },
  });
}
