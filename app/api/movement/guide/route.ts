import { movementPost } from "../../../../lib/db/movement-live-http";

export const dynamic = "force-dynamic";
export async function GET() {
  return Response.json(
    { preflight: null },
    { headers: { "Cache-Control": "no-store" } },
  );
}
export const POST = movementPost("guide", "submit");
