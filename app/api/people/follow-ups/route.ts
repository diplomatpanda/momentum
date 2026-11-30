import { listFollowUps } from "../../../../lib/db/people-follow-ups";
import { getDb } from "../../../../lib/db/client";
import {
  InteractionInputError,
  InteractionConflictError,
} from "../../../../lib/db/people-interactions";

export const dynamic = "force-dynamic";

function noStore(response: Response) {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const view = url.searchParams.get("view") ?? "all";
  if (
    view !== "all" &&
    view !== "overdue" &&
    view !== "today" &&
    view !== "upcoming" &&
    view !== "completed"
  )
    return noStore(
      Response.json({ error: "Invalid follow-up view." }, { status: 400 }),
    );
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 25 : Number(rawLimit);
  if (
    (rawLimit !== null && !/^\d+$/.test(rawLimit)) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 50
  )
    return noStore(
      Response.json({ error: "Invalid follow-up limit." }, { status: 400 }),
    );
  try {
    const ready = await getDb()
      .sql`SELECT 1 FROM schema_migrations WHERE id='0039_people_followups_privacy'`;
    if (!ready[0])
      return noStore(
        Response.json(
          { error: "Follow-up views are unavailable." },
          { status: 503 },
        ),
      );
    const followUps = await listFollowUps({
      ownerKey: "local",
      view,
      limit,
    });
    return noStore(
      Response.json({
        followUps,
        total: followUps[0]?.totalCount ?? 0,
      }),
    );
  } catch (error) {
    if (
      error instanceof InteractionInputError ||
      error instanceof InteractionConflictError
    )
      return noStore(
        Response.json({ error: error.message }, { status: error.status }),
      );
    return noStore(
      Response.json(
        { error: "Follow-up views are unavailable." },
        { status: 503 },
      ),
    );
  }
}
