import { createHash } from "node:crypto";
import type { getDb } from "./client";

type Tx = ReturnType<typeof getDb>["sql"];

export type GuidePeopleSelection = {
  personId: string;
  interactionIds: string[];
  followUpInteractionIds: string[];
  personVersion?: number;
  personChecksum?: string;
  interactionRefs?: GuidePeopleReference[];
  followUpRefs?: GuidePeopleReference[];
};

export type GuidePeopleReference = {
  id: string;
  version: number;
  checksum: string;
};

export type GuidePeopleSummary = {
  id: string;
  version: number;
  checksum: string;
  occurredAt: string;
  body: string;
};

export type GuidePeopleContext = {
  person: {
    id: string;
    version: number;
    checksum: string;
    displayName: string;
    organization: string | null;
  };
  interactions: GuidePeopleSummary[];
  followUps: GuidePeopleSummary[];
};

export type PeopleContextRead = {
  context: GuidePeopleContext | null;
  unresolved: string[];
};

function checksum(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function timestamp(value: unknown) {
  // postgres returns timestamptz as a Date in the web process, but a raw
  // timestamp string can be returned by a separately bundled worker. Keep the
  // reviewed JSONB projection stable across those representations so the
  // worker's dispatch re-read does not reject an unchanged selection.
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function calendarDate(value: unknown) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const text = String(value);
  const leadingDate = /^(\d{4}-\d{2}-\d{2})/.exec(text)?.[1];
  if (leadingDate) return leadingDate;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? text : date.toISOString().slice(0, 10);
}

function unique(values: string[]) {
  return [...new Set(values.map((value) => value.toLowerCase()))];
}

function summary(
  row: Record<string, unknown>,
  kind: "interaction" | "follow_up",
): GuidePeopleSummary {
  const id = String(row.id).toLowerCase();
  const version = Number(row.version);
  const occurredAt = timestamp(row.occurred_at);
  const text = String(row.summary).trim();
  const followUpOn =
    row.follow_up_on == null ? null : calendarDate(row.follow_up_on);
  const followUpStatus =
    row.follow_up_status == null ? null : String(row.follow_up_status);
  const body =
    kind === "follow_up"
      ? [
          `Interaction on ${occurredAt.slice(0, 10)}: ${text}`,
          `Follow-up: ${followUpOn ?? "Not dated."}${followUpStatus ? ` (${followUpStatus})` : ""}`,
        ].join("\n")
      : `Interaction on ${occurredAt.slice(0, 10)}: ${text}`;
  return {
    id,
    version,
    checksum: checksum({ id, version, occurredAt, body }),
    occurredAt,
    body,
  };
}

/**
 * Read exactly the person and individually approved summaries named by the
 * Guide request. This projection intentionally excludes contact channels,
 * aliases, notes, relationships, and any other inherited People data.
 */
export async function readGuidePeopleContext(
  tx: Tx,
  selection: GuidePeopleSelection | null | undefined,
): Promise<PeopleContextRead> {
  if (!selection) return { context: null, unresolved: [] };
  const interactionIds = unique(selection.interactionIds);
  const followUpIds = unique(selection.followUpInteractionIds);
  const allIds = unique([...interactionIds, ...followUpIds]);
  const [person] = await tx`
    SELECT id, version, display_name, organization
    FROM people
    WHERE id=${selection.personId} AND owner_key='local'
  `;
  if (!person) return { context: null, unresolved: [selection.personId] };
  if (
    (selection.personVersion !== undefined &&
      Number(person.version) !== selection.personVersion) ||
    (selection.personChecksum !== undefined &&
      checksum({
        id: String(person.id).toLowerCase(),
        version: Number(person.version),
        displayName: String(person.display_name),
        organization:
          person.organization == null ? null : String(person.organization),
      }) !== selection.personChecksum)
  )
    return { context: null, unresolved: [selection.personId] };
  const rows = allIds.length
    ? await tx`
        SELECT id, person_id, version, occurred_at, summary,
               follow_up_on, follow_up_status
        FROM person_interactions
        WHERE owner_key='local' AND person_id=${selection.personId}
          AND id = ANY(${tx.array(allIds, 2950)}::uuid[])
        ORDER BY occurred_at DESC, id
      `
    : [];
  const byId = new Map(rows.map((row) => [String(row.id).toLowerCase(), row]));
  const unresolved = allIds.filter((id) => !byId.has(id));
  if (unresolved.length) return { context: null, unresolved };
  const interactions = interactionIds.map((id) =>
    summary(byId.get(id) as Record<string, unknown>, "interaction"),
  );
  const followUps = followUpIds.map((id) =>
    summary(byId.get(id) as Record<string, unknown>, "follow_up"),
  );
  const mismatched: string[] = [];
  const checkRefs = (
    refs: GuidePeopleReference[] | undefined,
    kind: "interaction" | "follow_up",
  ) => {
    for (const ref of refs ?? []) {
      const id = ref.id.toLowerCase();
      const row = byId.get(id) as Record<string, unknown>;
      if (kind === "follow_up" && row.follow_up_on == null) {
        mismatched.push(id);
        continue;
      }
      const actual = summary(row, kind);
      if (actual.version !== ref.version || actual.checksum !== ref.checksum)
        mismatched.push(id);
    }
  };
  checkRefs(selection.interactionRefs, "interaction");
  checkRefs(selection.followUpRefs, "follow_up");
  for (const id of followUpIds) {
    const row = byId.get(id) as Record<string, unknown>;
    if (row.follow_up_on == null) mismatched.push(id);
  }
  if (mismatched.length)
    return { context: null, unresolved: [...new Set(mismatched)] };
  const personValue = {
    id: String(person.id).toLowerCase(),
    version: Number(person.version),
    displayName: String(person.display_name),
    organization:
      person.organization == null ? null : String(person.organization),
  };
  return {
    unresolved: [],
    context: {
      person: {
        ...personValue,
        checksum: checksum(personValue),
      },
      interactions,
      followUps,
    },
  };
}

export function guidePeopleContextMatches(
  expected: GuidePeopleContext,
  actual: GuidePeopleContext,
) {
  const canonical = (value: GuidePeopleContext) =>
    JSON.stringify({
      person: {
        id: value.person.id,
        version: value.person.version,
        checksum: value.person.checksum,
        displayName: value.person.displayName,
        organization: value.person.organization,
      },
      interactions: value.interactions.map((item) => ({
        id: item.id,
        version: item.version,
        checksum: item.checksum,
        occurredAt: item.occurredAt,
        body: item.body,
      })),
      followUps: value.followUps.map((item) => ({
        id: item.id,
        version: item.version,
        checksum: item.checksum,
        occurredAt: item.occurredAt,
        body: item.body,
      })),
    });
  return canonical(expected) === canonical(actual);
}

export function guidePeopleSelectionMatchesContext(
  selection: GuidePeopleSelection | null | undefined,
  context: GuidePeopleContext | null | undefined,
) {
  if (!selection || !context) return !selection && !context;
  const sameIds = (left: string[], right: string[]) =>
    JSON.stringify([...left].map((id) => id.toLowerCase()).sort()) ===
    JSON.stringify([...right].map((id) => id.toLowerCase()).sort());
  if (
    selection.personId.toLowerCase() !== context.person.id.toLowerCase() ||
    !sameIds(
      selection.interactionIds,
      context.interactions.map(({ id }) => id),
    ) ||
    !sameIds(
      selection.followUpInteractionIds,
      context.followUps.map(({ id }) => id),
    )
  )
    return false;
  if (
    selection.personVersion !== undefined &&
    selection.personVersion !== context.person.version
  )
    return false;
  if (
    selection.personChecksum !== undefined &&
    selection.personChecksum !== context.person.checksum
  )
    return false;
  for (const [refs, summaries] of [
    [selection.interactionRefs, context.interactions],
    [selection.followUpRefs, context.followUps],
  ] as const) {
    for (const ref of refs ?? []) {
      const summary = summaries.find(
        (item) => item.id === ref.id.toLowerCase(),
      );
      if (
        !summary ||
        summary.version !== ref.version ||
        summary.checksum !== ref.checksum
      )
        return false;
    }
  }
  return true;
}
