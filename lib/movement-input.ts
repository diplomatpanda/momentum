import { isItemId } from "./db/http";
import type { GuideInput, GuideSourceInput } from "./db/assistant";
import type {
  GuidePeopleReference,
  GuidePeopleSelection,
} from "./db/people-agent-context";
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
  let people: GuidePeopleSelection | null = null;
  if (input.people !== undefined && input.peopleContext !== undefined)
    invalid("Provide one People context selection.");
  const rawPeople = input.peopleContext ?? input.people;
  if (rawPeople !== undefined && rawPeople !== null) {
    if (!rawPeople || typeof rawPeople !== "object" || Array.isArray(rawPeople))
      invalid("Selected People context is invalid.");
    const selected = rawPeople as Record<string, unknown>;
    if (
      Object.keys(selected).some(
        (key) =>
          ![
            "personId",
            "personVersion",
            "personChecksum",
            "interactionIds",
            "followUpInteractionIds",
            "followUpIds",
          ].includes(key),
      )
    )
      invalid("Selected People context has unsupported fields.");
    const personId = selected.personId;
    const rawInteractionIds = selected.interactionIds ?? [];
    const rawFollowUpInteractionIds =
      selected.followUpInteractionIds ?? selected.followUpIds ?? [];
    const references = (value: unknown) => {
      if (!Array.isArray(value)) return null;
      const refs: GuidePeopleReference[] = [];
      const ids: string[] = [];
      for (const entry of value) {
        if (isItemId(entry)) {
          ids.push(entry.toLowerCase());
          continue;
        }
        if (!entry || typeof entry !== "object" || Array.isArray(entry))
          return null;
        const ref = entry as Record<string, unknown>;
        if (
          !isItemId(ref.id) ||
          !Number.isSafeInteger(ref.version) ||
          Number(ref.version) < 1 ||
          typeof ref.checksum !== "string" ||
          !/^[a-f0-9]{64}$/i.test(ref.checksum)
        )
          return null;
        ids.push(ref.id.toLowerCase());
        refs.push({
          id: ref.id.toLowerCase(),
          version: Number(ref.version),
          checksum: ref.checksum.toLowerCase(),
        });
      }
      return { ids, refs };
    };
    const interactionValues = references(rawInteractionIds);
    const followUpValues = references(rawFollowUpInteractionIds);
    if (
      !isItemId(personId) ||
      !interactionValues ||
      !followUpValues ||
      interactionValues.ids.length > 10 ||
      followUpValues.ids.length > 10 ||
      (selected.personVersion !== undefined &&
        (!Number.isSafeInteger(selected.personVersion) ||
          Number(selected.personVersion) < 1)) ||
      (selected.personChecksum !== undefined &&
        (typeof selected.personChecksum !== "string" ||
          !/^[a-f0-9]{64}$/i.test(selected.personChecksum)))
    )
      invalid("Selected People context is invalid.");
    const all = [...interactionValues.ids, ...followUpValues.ids];
    if (new Set(all.map((id) => id.toLowerCase())).size !== all.length)
      invalid("Select each People summary once.");
    people = {
      personId: personId.toLowerCase(),
      interactionIds: interactionValues.ids,
      followUpInteractionIds: followUpValues.ids,
      ...(selected.personVersion === undefined
        ? {}
        : { personVersion: Number(selected.personVersion) }),
      ...(typeof selected.personChecksum === "string"
        ? { personChecksum: selected.personChecksum.toLowerCase() }
        : {}),
      ...(interactionValues.refs.length
        ? { interactionRefs: interactionValues.refs }
        : {}),
      ...(followUpValues.refs.length
        ? { followUpRefs: followUpValues.refs }
        : {}),
    };
  }
  return {
    requestId: input.requestId as string,
    question: input.question,
    sources,
    people,
    ...(isItemId(input.attemptRequestId)
      ? { attemptRequestId: input.attemptRequestId as string }
      : {}),
    ...(typeof input.preflightFingerprint === "string"
      ? { preflightFingerprint: input.preflightFingerprint }
      : {}),
  };
}
