import {
  decidePersonCandidate,
  PERSON_DECISION_STATUSES,
} from "../../../../../lib/db/people";
import {
  isItemId,
  mutationError,
  readJsonBody,
  rejectCrossOriginWrite,
} from "../../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await params;
  if (!isItemId(id))
    return Response.json({ error: "Candidate not found." }, { status: 404 });
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (!payload || typeof payload !== "object")
    return Response.json(
      { error: "Provide the current version, request ID and decision." },
      { status: 400 },
    );
  const value = payload as Record<string, unknown>;
  const decision = value.decision;
  if (
    !Number.isInteger(value.version) ||
    Number(value.version) < 1 ||
    !isItemId(value.requestId) ||
    !PERSON_DECISION_STATUSES.includes(
      decision as (typeof PERSON_DECISION_STATUSES)[number],
    )
  )
    return Response.json(
      { error: "Provide the current version, request ID and valid decision." },
      { status: 400 },
    );
  try {
    const result = await decidePersonCandidate({
      candidateId: id,
      requestId: value.requestId as string,
      version: Number(value.version),
      decision: decision as (typeof PERSON_DECISION_STATUSES)[number],
    });
    if (!result)
      return Response.json({ error: "Candidate not found." }, { status: 404 });
    if (result.conflict)
      return Response.json(
        {
          error:
            "This identity candidate changed elsewhere. Refresh and try again.",
          candidate: result.candidate,
        },
        { status: 409 },
      );
    return Response.json({ candidate: result.candidate });
  } catch (error) {
    return mutationError(error, "library");
  }
}
