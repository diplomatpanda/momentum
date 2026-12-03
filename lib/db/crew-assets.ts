import { getDb } from "./client";
import { CREW_ASSET_KINDS, type CrewAssetSnapshot } from "../crew-assignment";
export type CrewAssetKind = (typeof CREW_ASSET_KINDS)[number];

type Sql = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;

const KINDS = new Set<CrewAssetKind>(CREW_ASSET_KINDS);

function mapAsset(row: Row): CrewAssetSnapshot {
  const kind = String(row.kind) as CrewAssetKind;
  if (!KINDS.has(kind)) throw new Error("Invalid crew asset kind");
  return {
    id: String(row.id),
    version: Number(row.version),
    name: String(row.name),
    kind,
    ...(row.body == null ? {} : { body: String(row.body) }),
    ...(row.runtime_key == null ? {} : { runtimeKey: String(row.runtime_key) }),
  };
}
/** Resolve only owner-local, enabled, attached assets in a transaction-safe snapshot. */
export async function getCrewAssetSnapshots(
  agentId: string,
  sql: Sql = getDb().sql,
) {
  const rows = await sql`
    SELECT aa.asset_id AS id, aa.asset_version AS version, aa.asset_name AS name,
      aa.asset_kind AS kind, aa.asset_body AS body, aa.asset_runtime_key AS runtime_key
    FROM crew_agent_assets aa
    JOIN agents ag ON ag.id=aa.agent_id
    WHERE aa.agent_id=${agentId} AND ag.owner_key='local'
    ORDER BY aa.ordinal, aa.asset_name, aa.asset_id
  `;
  return rows.map(mapAsset);
}
