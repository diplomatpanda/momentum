import {
  decideRelevanceSuggestion,
  type RelevanceDecision,
} from "../../../../lib/db/relevance";
import {
  rejectCrossOriginWrite,
  isItemId,
  readJsonBody,
  workspaceMutationError,
} from "../../../../lib/db/http";

export const runtime = "nodejs";

const decisions = new Set<RelevanceDecision>(["kept", "snoozed", "dismissed"]);

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    return Response.json(
      { error: "Send a JSON suggestion decision." },
      { status: 415 },
    );
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  const signalId =
    payload && typeof payload.signalId === "string"
      ? payload.signalId.trim()
      : "";
  const evidenceFingerprint =
    payload && typeof payload.evidenceFingerprint === "string"
      ? payload.evidenceFingerprint.trim()
      : "";
  const sourceItemId = payload?.sourceItemId;
  const sourceItemVersion = payload?.sourceItemVersion;
  const requestId = payload?.requestId;
  const decision = payload?.decision;
  if (
    !signalId ||
    signalId.length > 500 ||
    !evidenceFingerprint ||
    evidenceFingerprint.length > 1000 ||
    !isItemId(sourceItemId) ||
    !Number.isInteger(sourceItemVersion) ||
    sourceItemVersion < 1 ||
    !isItemId(requestId) ||
    !decisions.has(decision)
  )
    return Response.json(
      {
        error:
          "Provide a suggestion ID, source fingerprint, request ID, and Keep, Snooze, or Dismiss decision.",
      },
      { status: 400 },
    );
  try {
    await decideRelevanceSuggestion(
      signalId,
      decision,
      evidenceFingerprint,
      requestId,
      sourceItemId,
      sourceItemVersion,
    );
    return Response.json({ ok: true });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
