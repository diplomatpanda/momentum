import Link from "next/link";
import { getDb } from "../lib/db/client";
import { assetRoot } from "../lib/asset-storage";
import {
  readVaultArchive,
  vaultSourceCopyRoot,
} from "../scripts/vault/archive-store.mjs";

export async function VaultOrigins({
  id,
  kind,
}: {
  id: string;
  kind: "project" | "project-area" | "quest" | "quest-group" | "note";
}) {
  const { sql } = getDb();
  const paths = await sql<{ path: string; checksum: string }[]>`
    SELECT e.source_path AS path, e.source_checksum AS checksum
    FROM hq_migration_entries e JOIN hq_migration_batches b ON b.id=e.batch_id
    WHERE b.owner_key='local' AND b.state='applied' AND e.destination_id=${id}
      AND (e.entry_kind=${kind} OR (${kind}='note' AND e.entry_kind='review'))
      AND e.status IN ('committed','unchanged')
    UNION
    SELECT l.source_path, l.source_checksum FROM import_ledger_entries l
    JOIN import_scope_acceptances a USING (batch_id)
    WHERE a.owner_key='local' AND l.destination_id=${id} AND l.destination_kind=${kind}
      AND l.status='committed'
    ORDER BY path,checksum`;
  if (!paths.length) return null;
  const root = assetRoot();
  const catalog = root
    ? await readVaultArchive(vaultSourceCopyRoot(root)).catch(() => null)
    : null;
  const byPath = new Map(catalog?.files.map((file) => [file.path, file]));
  return (
    <details className="workspace-panel">
      <summary>Obsidian sources</summary>
      <ul>
        {paths.map((p) => {
          const file = byPath.get(p.path);
          return (
            <li key={p.path + p.checksum}>
              {file?.sha256 === p.checksum ? (
                <Link href={`/library/vault/${file.id}`}>{p.path}</Link>
              ) : (
                p.path
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
