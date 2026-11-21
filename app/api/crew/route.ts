import { getCrew } from "../../../lib/db/crew";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(
      { agents: await getCrew() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "Crew unavailable. Try again in a moment." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
