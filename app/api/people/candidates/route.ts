import { listPersonCandidates } from "../../../../lib/db/people";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(
      { candidates: await listPersonCandidates() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "People unavailable. Try again in a moment." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
