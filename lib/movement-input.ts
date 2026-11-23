import { isItemId } from "./db/http";
import type { GuideInput, GuideSourceInput } from "./db/assistant";
import { WorkspaceError } from "./workspace";

function invalid(message: string): never {
  throw new WorkspaceError(message, 400);
}

export function readGuideInput(value: unknown): GuideInput {
  if (!value || typeof value !== "object" || Array.isArray(value))
    invalid("Provide a Movement question.");
  const input = value as Record<string, unknown>;
  if (
    !isItemId(input.requestId) ||
    typeof input.question !== "string" ||
    !input.question.trim() ||
    input.question.length > 2000
  )
    invalid("Provide a question and request ID.");
  const rawSources = input.sources ?? [];
  if (!Array.isArray(rawSources) || rawSources.length > 5)
    invalid("Select up to five sources.");
  const sources = rawSources.map((raw): GuideSourceInput => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      invalid("Selected sources are invalid.");
    const source = raw as Record<string, unknown>;
    if (
      (source.kind !== "library" && source.kind !== "project_checkpoint") ||
      !isItemId(source.id)
    )
      invalid("Selected sources are invalid.");
    if (
      source.version !== undefined &&
      (!Number.isSafeInteger(source.version) || Number(source.version) < 1)
    )
      invalid("Selected source versions are invalid.");
    return {
      kind: source.kind,
      id: source.id as string,
      ...(source.version === undefined
        ? {}
        : { version: Number(source.version) }),
      ...(typeof source.checksum === "string"
        ? { checksum: source.checksum }
        : {}),
    };
  });
  if (
    new Set(sources.map((source) => `${source.kind}:${source.id}`)).size !==
    sources.length
  )
    invalid("Select each source once.");
  return {
    requestId: input.requestId as string,
    question: input.question,
    sources,
    ...(isItemId(input.attemptRequestId)
      ? { attemptRequestId: input.attemptRequestId as string }
      : {}),
    ...(typeof input.preflightFingerprint === "string"
      ? { preflightFingerprint: input.preflightFingerprint }
      : {}),
  };
}
