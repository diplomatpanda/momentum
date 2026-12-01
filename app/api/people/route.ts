import {
  createPerson,
  PersonInputError,
  listPeople,
  type PersonContactChannel,
  type PersonProvenanceInput,
} from "../../../lib/db/people";
import {
  isItemId,
  mutationError,
  readJsonBody,
  rejectCrossOriginWrite,
} from "../../../lib/db/http";

export const dynamic = "force-dynamic";

function validChannels(value: unknown): value is PersonContactChannel[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        item &&
        typeof item === "object" &&
        typeof item.kind === "string" &&
        typeof item.value === "string" &&
        (item.label === undefined || typeof item.label === "string"),
    )
  );
}

function validProvenance(value: unknown): value is PersonProvenanceInput[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        item &&
        typeof item === "object" &&
        [
          "display_name",
          "alias",
          "organization",
          "contact_channels",
          "notes",
        ].includes(item.fieldName) &&
        isItemId(item.sourceItemId) &&
        (item.fieldKey === undefined ||
          item.fieldKey === null ||
          typeof item.fieldKey === "string") &&
        (item.sourceItemVersion === undefined ||
          item.sourceItemVersion === null ||
          (Number.isInteger(item.sourceItemVersion) &&
            item.sourceItemVersion > 0)) &&
        (item.sourceLocator === undefined ||
          item.sourceLocator === null ||
          typeof item.sourceLocator === "string"),
    )
  );
}

function validPersonPayload(payload: unknown): payload is {
  requestId: string;
  displayName: string;
  aliases?: string[];
  organization?: string | null;
  contactChannels?: PersonContactChannel[];
  notes?: string;
  provenance?: PersonProvenanceInput[];
} {
  if (!payload || typeof payload !== "object") return false;
  const value = payload as Record<string, unknown>;
  return (
    isItemId(value.requestId) &&
    typeof value.displayName === "string" &&
    value.displayName.trim().length > 0 &&
    (value.aliases === undefined ||
      (Array.isArray(value.aliases) &&
        value.aliases.every((alias) => typeof alias === "string"))) &&
    (value.organization === undefined ||
      value.organization === null ||
      typeof value.organization === "string") &&
    (value.contactChannels === undefined ||
      validChannels(value.contactChannels)) &&
    (value.notes === undefined || typeof value.notes === "string") &&
    (value.provenance === undefined || validProvenance(value.provenance))
  );
}

export async function GET() {
  try {
    return Response.json(
      { people: await listPeople() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "People unavailable. Try again in a moment." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    return Response.json(
      { error: "Send a JSON person record." },
      { status: 415 },
    );
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (!validPersonPayload(payload))
    return Response.json(
      { error: "Provide a request ID, display name and valid person fields." },
      { status: 400 },
    );
  try {
    const result = await createPerson(payload);
    if (!result)
      return Response.json(
        { error: "This request ID was already used for a different person." },
        { status: 409 },
      );
    return Response.json(
      { person: result.person },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    if (error instanceof PersonInputError)
      return Response.json({ error: error.message }, { status: error.status });
    return mutationError(error, "library");
  }
}
