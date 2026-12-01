import { getDb } from "../../../../lib/db/client";
import {
  getOfflineRecord,
  type OfflineRecord,
  type SqlExecutor,
} from "../../../../lib/db/offline-feed";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" };
const PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 250;

function parseCursor(
  value: string | null,
): { epoch: string; sequence: bigint } | null {
  if (!value) return null;
  const match = /^([0-9a-f-]{36})[:|](\d+)$/.exec(value);
  if (!match) return null;
  try {
    const sequence = BigInt(match[2]);
    return sequence >= 0n ? { epoch: match[1], sequence } : null;
  } catch {
    return null;
  }
}

function limitOf(request: Request) {
  const value = Number(
    new URL(request.url).searchParams.get("limit") ?? PAGE_SIZE,
  );
  return Number.isInteger(value) && value > 0
    ? Math.min(value, MAX_PAGE_SIZE)
    : PAGE_SIZE;
}

export async function GET(request: Request) {
  const cursor = parseCursor(new URL(request.url).searchParams.get("cursor"));
  if (!cursor)
    return Response.json(
      { error: "Provide a valid changes cursor." },
      { status: 400, headers: noStore },
    );
  try {
    const { sql } = getDb();
    const page = await sql.begin(
      "isolation level repeatable read read only",
      async (tx) => {
        const executor = tx as unknown as SqlExecutor;
        const [state] = await executor`
            SELECT epoch, restore_generation
            FROM offline_sync_state
            WHERE id=TRUE`;
        if (!state) throw new Error("offline sync state is unavailable");
        const epoch = String(state.epoch);
        if (epoch !== cursor.epoch) return { expired: true as const };
        const [bounds] = await executor`
        SELECT coalesce(min(sequence), 0)::text AS first_sequence,
               coalesce(max(sequence), 0)::text AS last_sequence
        FROM offline_sync_changes WHERE owner_key='local'`;
        const first = BigInt(bounds.first_sequence);
        const last = BigInt(bounds.last_sequence);
        if (first > 0n && cursor.sequence < first - 1n)
          return { expired: true as const };
        const rows = await executor`
        SELECT sequence::text, kind, entity_id, version, operation
        FROM offline_sync_changes
        WHERE owner_key='local' AND sequence > ${cursor.sequence.toString()}
        ORDER BY sequence LIMIT ${limitOf(request)}`;
        const records: OfflineRecord[] = [];
        for (const row of rows) {
          const kind = String(row.kind) as OfflineRecord["kind"];
          const id = String(row.entity_id);
          if (row.operation === "delete") {
            records.push({
              kind,
              id,
              version: Number(row.version),
              data: null,
            });
            continue;
          }
          const current = await getOfflineRecord(executor, kind, id);
          records.push(
            current ?? { kind, id, version: Number(row.version), data: null },
          );
        }
        const nextSequence = rows.length
          ? String(rows[rows.length - 1].sequence)
          : cursor.sequence.toString();
        return {
          expired: false as const,
          epoch,
          restoreGeneration: state.restore_generation
            ? String(state.restore_generation)
            : null,
          cursor: `${epoch}:${nextSequence}`,
          nextCursor: `${epoch}:${nextSequence}`,
          records,
          hasMore:
            rows.length === limitOf(request) && BigInt(nextSequence) < last,
        };
      },
    );
    if (page.expired)
      return Response.json(
        { error: "Changes cursor expired.", bootstrapRequired: true },
        { status: 410, headers: noStore },
      );
    return Response.json(page, { headers: noStore });
  } catch {
    return Response.json(
      { error: "Workspace unavailable. Try again in a moment." },
      { status: 503, headers: noStore },
    );
  }
}
