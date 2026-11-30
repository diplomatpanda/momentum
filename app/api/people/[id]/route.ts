import {
  getPerson,
  PersonInputError,
  updatePerson,
  type PersonContactChannel,
  type PersonProvenanceInput,
} from "../../../../lib/db/people";
import {
  isItemId,
  mutationError,
  mutationEntityResponse,
  readJsonBody,
  rejectCrossOriginWrite,
} from "../../../../lib/db/http";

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

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!isItemId(id))
    return Response.json({ error: "Person not found." }, { status: 404 });
  try {
    const person = await getPerson(id);
    return person
      ? Response.json({ person }, { headers: { "Cache-Control": "no-store" } })
      : Response.json({ error: "Person not found." }, { status: 404 });
  } catch {
    return Response.json(
      { error: "People unavailable. Try again in a moment." },
      { status: 503 },
    );
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await params;
  if (!isItemId(id))
    return Response.json({ error: "Person not found." }, { status: 404 });
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (!payload || typeof payload !== "object")
    return Response.json(
      { error: "Provide the current version and person fields." },
      { status: 400 },
    );
  const value = payload as Record<string, unknown>;
  if (
    !Number.isInteger(value.version) ||
    Number(value.version) < 1 ||
    (value.displayName !== undefined &&
      (typeof value.displayName !== "string" || !value.displayName.trim())) ||
    (value.aliases !== undefined &&
      (!Array.isArray(value.aliases) ||
        !value.aliases.every((alias) => typeof alias === "string"))) ||
    (value.organization !== undefined &&
      value.organization !== null &&
      typeof value.organization !== "string") ||
    (value.contactChannels !== undefined &&
      !validChannels(value.contactChannels)) ||
    (value.notes !== undefined && typeof value.notes !== "string") ||
    (value.provenance !== undefined && !validProvenance(value.provenance))
  )
    return Response.json(
      { error: "Provide the current version and valid person fields." },
      { status: 400 },
    );
  try {
    const result = await updatePerson(id, {
      version: Number(value.version),
      ...(value.displayName === undefined
        ? {}
        : { displayName: value.displayName as string }),
      ...(value.aliases === undefined
        ? {}
        : { aliases: value.aliases as string[] }),
      ...(value.organization === undefined
        ? {}
        : { organization: value.organization as string | null }),
      ...(value.contactChannels === undefined
        ? {}
        : { contactChannels: value.contactChannels as PersonContactChannel[] }),
      ...(value.notes === undefined ? {} : { notes: value.notes as string }),
      ...(value.provenance === undefined
        ? {}
        : { provenance: value.provenance as PersonProvenanceInput[] }),
    });
    if (!result)
      return Response.json({ error: "Person not found." }, { status: 404 });
    return mutationEntityResponse({
      key: "person",
      value: result.person,
      conflict: result.conflict,
      conflictMessage: "This person changed elsewhere. Refresh and try again.",
    });
  } catch (error) {
    if (error instanceof PersonInputError)
      return Response.json({ error: error.message }, { status: error.status });
    return mutationError(error, "library");
  }
}
