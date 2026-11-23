import { getPerson } from "../../../../../lib/db/people";
import {
  createRelationship,
  listRelationships,
} from "../../../../../lib/db/people-interactions";
import {
  interactionError,
  parseCreateRelationship,
} from "../../../../../lib/db/people-interactions-http";
import { isItemId, rejectCrossOriginWrite } from "../../../../../lib/db/http";
import { readBoundedJsonBody } from "../../../../../lib/db/people-interactions-http";

export const dynamic = "force-dynamic";

async function requirePerson(id: string) {
  return (await getPerson(id))
    ? null
    : Response.json({ error: "Person not found." }, { status: 404 });
}

function grouped(values: Awaited<ReturnType<typeof listRelationships>>) {
  return {
    library: values
      .filter((value) => value.targetKind === "library")
      .map(related),
    projects: values
      .filter((value) => value.targetKind === "project")
      .map(related),
    quests: values.filter((value) => value.targetKind === "quest").map(related),
  };
}

function related(value: Awaited<ReturnType<typeof listRelationships>>[number]) {
  return {
    id: value.id,
    targetId: value.targetId,
    title: value.targetTitle,
    status: value.targetStatus,
    state: value.targetState,
    version: value.version,
    createdAt: value.createdAt,
  };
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
    return Response.json({
      relationships: grouped(await listRelationships(id)),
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
      { error: "Send a JSON relationship record." },
      { status: 415 },
    );
  let body: unknown;
  try {
    body = await readBoundedJsonBody(request);
  } catch (error) {
    return interactionError(error);
  }
  const payload = parseCreateRelationship(body);
  if (!payload)
    return Response.json(
      { error: "Provide a request ID and valid relationship target." },
      { status: 400 },
    );
  try {
    const missing = await requirePerson(id);
    if (missing) return missing;
    const result = await createRelationship({ ...payload, personId: id });
    return Response.json(
      { relationship: result.relationship },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    return interactionError(error);
  }
}
