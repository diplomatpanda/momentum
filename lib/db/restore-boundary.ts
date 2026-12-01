import type { SqlExecutor } from "./offline-feed";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function restoreGenerationMismatch(
  sql: SqlExecutor,
  request: Request,
) {
  const [state] = await sql`
    SELECT restore_generation
    FROM offline_sync_state
    WHERE id=TRUE`;
  const current = state?.restore_generation
    ? String(state.restore_generation)
    : null;
  if (!current) return false;
  const supplied = request.headers.get("X-Momentum-Restore-Generation");
  return !supplied || !UUID.test(supplied) || supplied !== current;
}

export function restoreRequiredResponse() {
  return Response.json(
    {
      error:
        "The workspace has been restored. Download its current state before writing.",
      restoreRequired: true,
      bootstrapRequired: true,
    },
    { status: 409, headers: { "Cache-Control": "no-store" } },
  );
}
