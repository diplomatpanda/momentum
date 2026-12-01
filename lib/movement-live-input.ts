import { isItemId } from "./db/http";
import { readGuidePeopleSelection } from "./movement-input";
import type { GuidePeopleSelection } from "./db/people-agent-context";
import {
  MOVEMENT_MAX_SOURCES,
  movementSourceKind,
  type MovementMode,
  type MovementSourceRef,
  type MovementTarget,
} from "./movement-contract";
import { WorkspaceError } from "./workspace";

export type LiveMovementInput = {
  requestId: string;
  question: string;
  sources: MovementSourceRef[];
  target: MovementTarget | null;
  previousRunId: string | null;
  revisionNote: string | null;
  preflightFingerprint?: string;
  people?: GuidePeopleSelection | null;
  /** Set only by the dedicated Review assistant route. */
  reviewItemId?: string;
  reviewReaderPreview?: { contentSha256: string };
  outputDetail?: "brief" | "detailed";
  dateRange?: { from: string | null; to: string | null };
};

const hash = /^[a-f0-9]{64}$/;
const invalid = (message: string): never => {
  throw new WorkspaceError(message, 400);
};

function record(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return invalid("Provide a valid Movement request.");
  const result = value as Record<string, unknown>;
  if (Object.keys(result).some((key) => !keys.includes(key)))
    return invalid("The Movement request has unsupported fields.");
  return result;
}

function targetFrom(mode: MovementMode, value: unknown): MovementTarget | null {
  if (mode !== "coordinator") {
    if (value !== undefined && value !== null)
      invalid("Only a plan has a workspace target.");
    return null;
  }
  const { kind, projectId } = record(value, ["kind", "projectId"]);
  if (kind === "existing_project" && isItemId(projectId))
    return { kind, projectId: projectId.toLowerCase() };
  if (
    (kind === "new_project" || kind === "standalone") &&
    projectId === undefined
  )
    return { kind };
  return invalid("Select where this plan should go.");
}

export function readLiveMovementInput(
  mode: MovementMode,
  value: unknown,
  options: { allowReviewItem?: boolean } = {},
): LiveMovementInput {
  const input = record(value, [
    "destination",
    "requestId",
    "question",
    "sources",
    "target",
    "previousRunId",
    "revisionNote",
    "preflightFingerprint",
    "people",
    ...(options.allowReviewItem ? ["reviewItemId"] : []),
    ...(options.allowReviewItem ? ["reviewReaderPreview"] : []),
    "outputDetail",
    "dateRange",
  ]);
  if (input.destination !== "opencode" || !isItemId(input.requestId))
    return invalid("Provide the reviewed OpenCode destination and request ID.");
  const question =
    typeof input.question === "string" ? input.question.trim() : "";
  if (
    (!question && mode !== "briefing") ||
    question.length > 2_000 ||
    (input.question !== undefined && typeof input.question !== "string")
  )
    return invalid("Provide a question or goal of up to 2,000 characters.");
  if (
    !Array.isArray(input.sources) ||
    input.sources.length > MOVEMENT_MAX_SOURCES
  )
    return invalid("Choose up to five sources.");
  const sources = input.sources.map((value: unknown): MovementSourceRef => {
    const { kind, id, version, checksum } = record(value, [
      "kind",
      "id",
      "version",
      "checksum",
    ]);
    if (
      !movementSourceKind(mode, kind) ||
      !isItemId(id) ||
      (version !== undefined &&
        (!Number.isSafeInteger(version) || Number(version) < 1)) ||
      (checksum !== undefined &&
        (typeof checksum !== "string" || !hash.test(checksum)))
    )
      return invalid("A selected Movement source is invalid.");
    return {
      kind,
      id: id.toLowerCase(),
      version: version as number | undefined,
      checksum: checksum as string | undefined,
    };
  });
  if (
    new Set(sources.map(({ kind, id }) => kind + ":" + id)).size !==
    sources.length
  )
    return invalid("Choose each source once.");
  if (mode === "briefing" && sources.length === 0)
    return invalid("Choose at least one fact for this briefing.");
  const people =
    mode === "guide" ? readGuidePeopleSelection(input.people) : null;
  if (mode !== "guide" && input.people !== undefined && input.people !== null)
    return invalid("People context is available only to Movement Guide.");
  const outputDetail =
    input.outputDetail === undefined
      ? "brief"
      : input.outputDetail === "brief" || input.outputDetail === "detailed"
        ? input.outputDetail
        : invalid("Choose a supported briefing detail.");
  let dateRange: { from: string | null; to: string | null } | undefined;
  if (input.dateRange !== undefined) {
    const range = record(input.dateRange, ["from", "to"]);
    const from = range.from == null ? null : String(range.from);
    const to = range.to == null ? null : String(range.to);
    if (
      (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) ||
      (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) ||
      (from && to && from > to)
    )
      return invalid("Choose a valid briefing date range.");
    dateRange = { from, to };
  }
  if (input.previousRunId != null && !isItemId(input.previousRunId))
    return invalid("The earlier Movement run is invalid.");
  if (
    input.revisionNote != null &&
    (typeof input.revisionNote !== "string" ||
      input.revisionNote.length > 2_000 ||
      !input.previousRunId)
  )
    return invalid(
      "Review notes require an earlier run and can use up to 2,000 characters.",
    );
  if (
    input.preflightFingerprint !== undefined &&
    (typeof input.preflightFingerprint !== "string" ||
      !hash.test(input.preflightFingerprint))
  )
    return invalid("The reviewed Movement scope is invalid.");
  if (options.allowReviewItem && !isItemId(input.reviewItemId))
    return invalid("Provide a valid Review item.");
  let reviewReaderPreview: { contentSha256: string } | undefined;
  if (options.allowReviewItem && input.reviewReaderPreview !== undefined) {
    const preview = record(input.reviewReaderPreview, ["contentSha256"]);
    if (
      typeof preview.contentSha256 !== "string" ||
      !hash.test(preview.contentSha256)
    )
      return invalid("The selected Review reader preview is invalid.");
    reviewReaderPreview = { contentSha256: preview.contentSha256 };
  }
  return {
    requestId: input.requestId.toLowerCase(),
    question:
      question ||
      "Summarize the selected workspace facts for a short briefing.",
    outputDetail,
    ...(dateRange ? { dateRange } : {}),
    sources,
    target: targetFrom(mode, input.target),
    previousRunId: isItemId(input.previousRunId)
      ? input.previousRunId.toLowerCase()
      : null,
    revisionNote:
      typeof input.revisionNote === "string"
        ? input.revisionNote.trim() || null
        : null,
    preflightFingerprint:
      typeof input.preflightFingerprint === "string"
        ? input.preflightFingerprint
        : undefined,
    people,
    ...(options.allowReviewItem && isItemId(input.reviewItemId)
      ? { reviewItemId: input.reviewItemId.toLowerCase() }
      : {}),
    ...(reviewReaderPreview ? { reviewReaderPreview } : {}),
  };
}
