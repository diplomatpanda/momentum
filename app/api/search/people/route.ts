import { rejectCrossOriginWrite } from "../../../../lib/db/http";
import {
  InteractionJsonTooLargeError,
  readBoundedJsonBody,
} from "../../../../lib/db/people-interactions-http";
import {
  PersonInputError,
  searchSelectedPeople,
} from "../../../../lib/db/people";

export const dynamic = "force-dynamic";

function reply(body: object, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) {
    denied.headers.set("Cache-Control", "no-store");
    return denied;
  }
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  )
    return reply({ error: "Send a JSON People search." }, 415);
  try {
    const people = await searchSelectedPeople(
      await readBoundedJsonBody(request),
    );
    return reply({ people });
  } catch (error) {
    if (
      error instanceof InteractionJsonTooLargeError ||
      error instanceof PersonInputError
    )
      return reply({ error: error.message }, error.status);
    return reply({ error: "People search is unavailable. Try again." }, 503);
  }
}
