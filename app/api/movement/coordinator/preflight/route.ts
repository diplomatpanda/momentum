import { movementPost } from "../../../../../lib/db/movement-live-http";

export const dynamic = "force-dynamic";
export const POST = movementPost("coordinator", "preflight");
