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
  return value instanceof Date ? value.toISOString() : String(value);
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
  const followUpOn = row.follow_up_on == null ? null : String(row.follow_up_on);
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
  const expected = new Map(
    [...(selection.interactionRefs ?? []), ...(selection.followUpRefs ?? [])].map(
      (ref) => [ref.id.toLowerCase(), ref],
    ),
  );
  const mismatched = [...expected].filter(([id, ref]) => {
    const row = byId.get(id) as Record<string, unknown>;
    const actual = summary(
      row,
      followUpIds.includes(id) ? "follow_up" : "interaction",
    );
    return actual.version !== ref.version || actual.checksum !== ref.checksum;
  });
  if (mismatched.length) return { context: null, unresolved: mismatched.map(([id]) => id) };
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
  return JSON.stringify(expected) === JSON.stringify(actual);
}
