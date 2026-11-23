import { getPerson } from "../../../../../lib/db/people";
import {
  createInteraction,
  listInteractions,
} from "../../../../../lib/db/people-interactions";
import {
  interactionError,
  parseCreateInteraction,
} from "../../../../../lib/db/people-interactions-http";
import { isItemId, rejectCrossOriginWrite } from "../../../../../lib/db/http";
import { readBoundedJsonBody } from "../../../../../lib/db/people-interactions-http";

export const dynamic = "force-dynamic";

async function requirePerson(id: string) {
  return (await getPerson(id))
    ? null
    : Response.json({ error: "Person not found." }, { status: 404 });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!isItemId(id))
    return Response.json({ error: "Person not found." }, { status: 404 });
  try {
    const missing = await requirePerson(id);
    if (missing) return missing;
    const values = await listInteractions(id);
    return Response.json({
      interactions: values.map(({ provenance, ...interaction }) => ({
        ...interaction,
        provenanceCount: provenance.length,
      })),
    });
  } catch (error) {
    return interactionError(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await params;
  if (!isItemId(id))
    return Response.json({ error: "Person not found." }, { status: 404 });
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    return Response.json(
      { error: "Send a JSON interaction record." },
      { status: 415 },
    );
  let body: unknown;
  try {
    body = await readBoundedJsonBody(request);
  } catch (error) {
    return interactionError(error);
  }
  const payload = parseCreateInteraction(body);
  if (!payload)
    return Response.json(
      { error: "Provide a request ID and valid interaction fields." },
      { status: 400 },
    );
  try {
    const missing = await requirePerson(id);
    if (missing) return missing;
    const result = await createInteraction({ ...payload, personId: id });
    return Response.json(
      { interaction: result.interaction },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    return interactionError(error);
  }
}
