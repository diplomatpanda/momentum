import { randomUUID } from "node:crypto";
import { getDb } from "../../../../lib/db/client";
import {
  listOfflineRecords,
  OFFLINE_KINDS,
  type OfflineRecord,
  type SqlExecutor,
} from "../../../../lib/db/offline-feed";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" };
const PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 250;
const SESSION_TTL_MINUTES = 15;
const MAX_PAGE_BYTES = 512 * 1024;

function limitOf(request: Request) {
  const value = Number(
    new URL(request.url).searchParams.get("limit") ?? PAGE_SIZE,
  );
  return Number.isInteger(value) && value > 0
    ? Math.min(value, MAX_PAGE_SIZE)
    : PAGE_SIZE;
}

function parseCursor(
  value: string | null,
): { id: string; offset: number } | null {
  if (!value) return null;
  const match = /^b:([0-9a-f-]{36}):(\d+)$/.exec(value);
  if (!match) return null;
  const offset = Number(match[2]);
  return Number.isSafeInteger(offset) && offset >= 0
    ? { id: match[1], offset }
    : null;
}

function nextCursor(id: string, offset: number, total: number) {
  return offset < total ? `b:${id}:${offset}` : null;
}

function boundedRecords(
  records: OfflineRecord[],
  offset: number,
  limit: number,
) {
  const page: OfflineRecord[] = [];
  let bytes = 2;
  for (const record of records.slice(offset, offset + limit)) {
    const size = new TextEncoder().encode(JSON.stringify(record)).byteLength;
    if (page.length > 0 && bytes + size > MAX_PAGE_BYTES) break;
    page.push(record);
    bytes += size;
  }
  return page;
}

async function pageFor(
  sql: SqlExecutor,
  bootstrapId: string,
  offset: number,
  limit: number,
) {
  const [state] = await sql`
    SELECT epoch, restore_generation
    FROM offline_sync_state
    WHERE id=TRUE`;
  const [session] = await sql`
    SELECT id, epoch, snapshot_sequence, expires_at
    FROM offline_sync_bootstraps
    WHERE id=${bootstrapId} AND owner_key='local' AND expires_at > now()`;
  if (!session || !state || String(state.epoch) !== String(session.epoch))
    return null;
  const rows = await sql`
    SELECT kind, entity_id, version, data
    FROM offline_sync_bootstrap_records
    WHERE bootstrap_id=${bootstrapId} AND ordinal >= ${offset} AND ordinal < ${offset + limit}
    ORDER BY ordinal`;
  const [{ count }] = await sql`
    SELECT count(*)::int AS count FROM offline_sync_bootstrap_records WHERE bootstrap_id=${bootstrapId}`;
  const total = Number(count);
  const records = boundedRecords(
    rows.map((row) => ({
      kind: row.kind as OfflineRecord["kind"],
      id: String(row.entity_id),
      version: Number(row.version),
      data: row.data == null ? null : (row.data as Record<string, unknown>),
    })),
    0,
    rows.length,
  );
  const nextOffset = offset + records.length;
  return {
    epoch: String(session.epoch),
    restoreGeneration: state.restore_generation
      ? String(state.restore_generation)
      : null,
    snapshotSeq: String(session.snapshot_sequence),
    changesCursor: `${String(session.epoch)}:${String(session.snapshot_sequence)}`,
    records,
    nextCursor: nextCursor(bootstrapId, nextOffset, total),
    hasMore: nextOffset < total,
  };
}

export async function GET(request: Request) {
  const cursorValue = new URL(request.url).searchParams.get("cursor");
  const parsed = parseCursor(cursorValue);
  if (cursorValue && !parsed)
    return Response.json(
      { error: "Invalid bootstrap cursor." },
      { status: 400, headers: noStore },
    );
  const limit = limitOf(request);
  try {
    const { sql } = getDb();
    if (parsed) {
      const page = await pageFor(
        sql as unknown as SqlExecutor,
        parsed.id,
        parsed.offset,
        limit,
      );
      return page
        ? Response.json(page, { headers: noStore })
        : Response.json(
            { error: "Bootstrap cursor expired.", bootstrapRequired: true },
            { status: 410, headers: noStore },
          );
    }

    const page = await sql.begin(
      "isolation level repeatable read",
      async (tx) => {
        const executor = tx as unknown as SqlExecutor;
        await executor`DELETE FROM offline_sync_bootstraps WHERE expires_at <= now()`;
        const [state] = await executor`
          SELECT epoch, restore_generation
          FROM offline_sync_state
          WHERE id=TRUE`;
        if (!state) throw new Error("offline sync state is unavailable");
        const [highWater] =
          await executor`SELECT coalesce(max(sequence),0)::text AS sequence FROM offline_sync_changes WHERE owner_key='local'`;
        const snapshotSeq = String(highWater.sequence);
        const records = await listOfflineRecords(executor);
        const tombstones = await executor`
        SELECT DISTINCT ON (kind, entity_id) kind, entity_id, version
        FROM offline_sync_changes
        WHERE owner_key='local' AND operation='delete' AND sequence <= ${snapshotSeq}
        ORDER BY kind, entity_id, sequence DESC`;
        const recordKeys = new Set(
          records.map((record) => `${record.kind}:${record.id}`),
        );
        for (const tombstone of tombstones) {
          if (
            !(OFFLINE_KINDS as readonly string[]).includes(
              String(tombstone.kind),
            )
          )
            continue;
          const kind = String(tombstone.kind) as OfflineRecord["kind"];
          const key = `${kind}:${String(tombstone.entity_id)}`;
          if (!recordKeys.has(key)) {
            records.push({
              kind,
              id: String(tombstone.entity_id),
              version: Number(tombstone.version),
              data: null,
            });
            recordKeys.add(key);
          }
        }
        records.sort(
          (a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id),
        );
        const id = randomUUID();
        await executor`
        INSERT INTO offline_sync_bootstraps (id, owner_key, epoch, snapshot_sequence, expires_at)
        VALUES (${id}, 'local', ${state.epoch}, ${snapshotSeq}, now() + ${SESSION_TTL_MINUTES} * interval '1 minute')`;
        for (let start = 0; start < records.length; start += 500) {
          const batch = records
            .slice(start, start + 500)
            .map((record, offset) => ({
              ordinal: start + offset,
              kind: record.kind,
              entity_id: record.id,
              version: record.version,
              data: record.data,
            }));
          await executor`
            INSERT INTO offline_sync_bootstrap_records (bootstrap_id, ordinal, kind, entity_id, version, data)
            SELECT ${id}, ordinal, kind, entity_id, version, data
            FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
              AS rows(ordinal integer,kind text,entity_id text,version integer,data jsonb)`;
        }
        return {
          epoch: String(state.epoch),
          restoreGeneration: state.restore_generation
            ? String(state.restore_generation)
            : null,
          snapshotSeq,
          changesCursor: `${String(state.epoch)}:${snapshotSeq}`,
          records: boundedRecords(records, 0, limit),
          nextCursor: nextCursor(
            id,
            boundedRecords(records, 0, limit).length,
            records.length,
          ),
          hasMore: boundedRecords(records, 0, limit).length < records.length,
        };
      },
    );
    return Response.json(page, { headers: noStore });
  } catch {
    return Response.json(
      { error: "Workspace unavailable. Try again in a moment." },
      { status: 503, headers: noStore },
    );
  }
}
