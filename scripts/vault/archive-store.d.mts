import type { FileHandle } from "node:fs/promises";

export interface VaultArchiveFile {
  id: string;
  path: string;
  size: number;
  sha256: string;
  family: string;
  libraryId?: string;
}

export interface VaultArchive {
  version: 1;
  fingerprint: string;
  files: VaultArchiveFile[];
}

export interface VaultArchivePublishOptions {
  snapshot: string;
  acquisition:
    | string
    | {
        version: 1;
        fingerprint: string;
        files: Array<{ path: string; size: number; sha256: string }>;
      };
  index:
    | string
    | {
        version: 1;
        files: Array<{ path: string; family: string; libraryId?: string }>;
      };
  out?: string;
}

export interface VaultArchiveSummary {
  mode: "published" | "replay" | "verified" | "restored";
  fingerprint: string;
  files: number;
  linkedFiles: number;
  bytes: number;
}

export const VAULT_SOURCE_COPY_DIRECTORY: "vault-source-copy";
export const VAULT_ARCHIVE_MANIFEST: "manifest.json";
export const VAULT_ARCHIVE_ACQUISITION: "acquisition.json";
export const VAULT_ARCHIVE_INDEX: "index.json";

export function vaultSourceCopyRoot(assetRoot?: string): string;
export function readVaultArchive(root: string): Promise<VaultArchive | null>;
export function openVaultArchiveSource(
  root: string,
  file: VaultArchiveFile,
): Promise<FileHandle>;
export function verifyVaultArchive(
  root: string,
): Promise<VaultArchiveSummary & { mode: "verified" }>;
export function publishVaultArchive(
  options: VaultArchivePublishOptions,
): Promise<VaultArchiveSummary & { mode: "published" | "replay" }>;
export function restoreVaultArchive(options: {
  archive: string;
  out: string;
}): Promise<VaultArchiveSummary & { mode: "restored" }>;
