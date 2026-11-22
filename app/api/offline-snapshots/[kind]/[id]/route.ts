import {
  getOfflineSnapshot,
  OfflineSnapshotError,
} from "../../../../../lib/db/offline-snapshots";
import { isItemId } from "../../../../../lib/db/http";
import { isOfflineSnapshotKind } from "../../../../../lib/offline-snapshot-contract";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

export async function GET(
  _request: Request,
  context: { params: Promise<{ kind: string; id: string }> },
) {
  const { kind, id } = await context.params;
  if (!isOfflineSnapshotKind(kind) || !isItemId(id))
    return Response.json(
      { error: "Provide a valid offline snapshot kind and UUID." },
      { status: 400, headers: noStore },
    );
  try {
    const snapshot = await getOfflineSnapshot(kind, id.toLowerCase());
    return snapshot
      ? Response.json(snapshot, { headers: noStore })
      : Response.json(
          { error: "Offline snapshot source not found." },
          { status: 404, headers: noStore },
        );
  } catch (error) {
    if (error instanceof OfflineSnapshotError)
      return Response.json(
        { error: error.message },
        { status: 413, headers: noStore },
      );
    return Response.json(
      { error: "Workspace unavailable. Try again in a moment." },
      { status: 503, headers: noStore },
    );
  }
}
