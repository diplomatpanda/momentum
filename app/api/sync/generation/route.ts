import { getDb } from "../../../../lib/db/client";

export const dynamic = "force-dynamic";

/** Read the opaque restore fence without creating a bootstrap session. */
export async function GET() {
  try {
    const { sql } = getDb();
    const [state] = await sql`
      SELECT restore_generation
      FROM offline_sync_state
      WHERE id=TRUE`;
    return Response.json(
      {
        restoreGeneration: state?.restore_generation
          ? String(state.restore_generation)
          : null,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "Workspace unavailable. Try again in a moment." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
