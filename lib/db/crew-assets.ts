import { getDb } from "./client";
import { WorkspaceError } from "../workspace";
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

export async function listCrewAssets(sql: Sql = getDb().sql) {
  const rows = await sql`
    SELECT id, version, name, kind, body, runtime_key, enabled, updated_at
    FROM crew_assets WHERE owner_key='local' ORDER BY kind, name, id
  `;
  return rows.map((row) => ({
    ...mapAsset(row),
    enabled: Boolean(row.enabled),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  }));
}

export async function createCrewAsset(input: {
  name: string;
  kind: CrewAssetKind;
  body?: string;
  runtimeKey?: string;
}) {
  const { sql } = getDb();
  const [row] = await sql`
    INSERT INTO crew_assets (id, name, kind, body, runtime_key)
    VALUES (gen_random_uuid(), ${input.name}, ${input.kind}, ${input.body ?? null}, ${input.runtimeKey ?? null})
    RETURNING id, version, name, kind, body, runtime_key, enabled, updated_at
  `;
  return row
    ? {
        ...mapAsset(row),
        enabled: Boolean(row.enabled),
        updatedAt: new Date(String(row.updated_at)).toISOString(),
      }
    : null;
}

/** Publish a new asset version; existing agent bindings remain pinned until rebound. */
export async function updateCrewAsset(input: {
  id: string;
  version: number;
  name: string;
  kind: CrewAssetKind;
  body?: string;
  runtimeKey?: string;
}) {
  const { sql } = getDb();
  const [row] = await sql`
    UPDATE crew_assets SET name=${input.name}, kind=${input.kind}, body=${input.body ?? null},
      runtime_key=${input.runtimeKey ?? null}, version=version+1, updated_at=now()
    WHERE id=${input.id} AND owner_key='local' AND version=${input.version}
      AND runtime_key IS NULL AND kind IN ('instruction','rule','skill','command')
    RETURNING id, version, name, kind, body, runtime_key, enabled, updated_at
  `;
  return row
    ? {
        ...mapAsset(row),
        enabled: Boolean(row.enabled),
        updatedAt: new Date(String(row.updated_at)).toISOString(),
      }
    : null;
}

export async function setCrewAgentAssets(
  agentId: string,
  assetIds: string[],
  sql: Sql = getDb().sql,
  upgrades: string[] = [],
) {
  const uniqueIds = [...new Set(assetIds)];
  const available =
    await sql`SELECT id FROM crew_assets WHERE owner_key='local' AND enabled AND id = ANY(${uniqueIds}::uuid[]) ORDER BY id FOR SHARE`;
  if (available.length !== uniqueIds.length)
    throw new WorkspaceError(
      "One or more selected Crew assets are unavailable.",
      409,
    );
  await sql`DELETE FROM crew_agent_assets WHERE agent_id=${agentId} AND NOT (asset_id = ANY(${uniqueIds}::uuid[]))`;
  for (const [ordinal, assetId] of uniqueIds.entries()) {
    if (upgrades.includes(assetId))
      await sql`DELETE FROM crew_agent_assets WHERE agent_id=${agentId} AND asset_id=${assetId}`;
    await sql`INSERT INTO crew_agent_assets (agent_id, asset_id, ordinal, asset_version, asset_name, asset_kind, asset_body, asset_runtime_key)
      SELECT ${agentId}, id, ${ordinal}, version, name, kind, body, runtime_key
      FROM crew_assets WHERE id=${assetId} AND owner_key='local' AND enabled
      ON CONFLICT (agent_id, asset_id) DO UPDATE SET ordinal=EXCLUDED.ordinal`;
  }
  return getCrewAssetSnapshots(agentId, sql);
}
