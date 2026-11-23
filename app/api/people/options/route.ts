import { listPersonOptions } from "../../../../lib/db/people";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(
      { people: await listPersonOptions() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "People options unavailable. Try again in a moment." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
