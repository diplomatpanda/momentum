import { getDb } from "./client";
import {
  InteractionConflictError,
  InteractionInputError,
} from "./people-interactions";

// The pure module is intentionally exercised independently by node:test. The
// server-side DAL consumes the same runtime validator without introducing a
// second transition implementation.
import {
  followUpResultChecksum,
  listFollowUps as listPureFollowUps,
  replayFollowUpAction,
  transitionFollowUp,
} from "../m25-follow-up-transition.mjs";

type SqlClient = ReturnType<typeof getDb>["sql"];
type FollowUpStatus = "none" | "pending" | "snoozed" | "completed";
type FollowUpAction = "snooze" | "complete" | "reschedule";

export type FollowUpActionInput = {
  ownerKey?: string;
  personId: string;
  interactionId: string;
  requestId: string;
  version: number;
  expectedFollowUpOn: string | null;
  expectedSnoozedUntil: string | null;
  action: FollowUpAction;
  until?: string | null;
  followUpOn?: string | null;
};

export type FollowUpInteraction = {
  id: string;
  ownerKey: string;
  personId: string;
  version: number;
  occurredAt: string;
  summary: string;
  channel: string;
  followUpOn: string | null;
  followUpStatus: FollowUpStatus;
  followUpSnoozedUntil: string | null;
  followUpCompletedAt: string | null;
  sourceItemId: string | null;
  sourceItemVersion: number | null;
  createdAt: string;
  updatedAt: string;
};

export type FollowUpActionResult = {
  interaction: FollowUpInteraction;
  requestId: string;
  action: FollowUpAction;
  resultingVersion: number;
  payloadHash: string;
  resultChecksum: string;
  replayed: boolean;
};

export type FollowUpListView = "all" | "overdue" | "today" | "upcoming";

export type FollowUpListRow = {
  id: string;
  personId: string;
  personDisplayName: string;
  version: number;
  followUpStatus: Exclude<FollowUpStatus, "none" | "completed">;
  followUpOn: string;
  followUpSnoozedUntil: string | null;
  followUpCompletedAt: null;
  bucket: "overdue" | "today" | "upcoming";
};

function timestamp(value: unknown) {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime()))
    throw new Error("Stored follow-up timestamp is invalid.");
  return date.toISOString();
}

function dateValue(value: unknown) {
  return value === null ? null : String(value);
}

function mapInteraction(row: Record<string, unknown>): FollowUpInteraction {
  const status = String(row.follow_up_status) as FollowUpStatus;
  if (!["none", "pending", "snoozed", "completed"].includes(status))
    throw new Error("Stored follow-up status is invalid.");
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key),
    personId: String(row.person_id),
    version: Number(row.version),
    occurredAt: timestamp(row.occurred_at),
    summary: String(row.summary),
    channel: String(row.channel),
    followUpOn: dateValue(row.follow_up_on),
    followUpStatus: status,
    followUpSnoozedUntil: dateValue(row.follow_up_snoozed_until),
    followUpCompletedAt:
      row.follow_up_completed_at === null
        ? null
        : timestamp(row.follow_up_completed_at),
    sourceItemId: row.source_item_id === null ? null : String(row.source_item_id),
    sourceItemVersion:
      row.source_item_version === null ? null : Number(row.source_item_version),
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  };
}

async function readInteraction(
  tx: SqlClient,
  interactionId: string,
  ownerKey: string,
  lock = false,
) {
  const rows = lock
    ? await tx`
        SELECT * FROM person_interactions
        WHERE id=${interactionId} AND owner_key=${ownerKey}
        FOR UPDATE
      `
    : await tx`
        SELECT * FROM person_interactions
        WHERE id=${interactionId} AND owner_key=${ownerKey}
      `;
  const [row] = rows;
  return row ? mapInteraction(row) : null;
}

async function readSnapshot(
  tx: SqlClient,
  interactionId: string,
  ownerKey: string,
  version: number,
  timestamps?: { createdAt: string; updatedAt: string },
) {
  const [row] = await tx`
    SELECT v.*, i.person_id
    FROM person_interaction_versions v
    JOIN person_interactions i
      ON i.id=v.interaction_id AND i.owner_key=v.owner_key
    WHERE v.interaction_id=${interactionId}
      AND v.owner_key=${ownerKey}
      AND v.version=${version}
  `;
  if (!row) return null;
  return mapInteraction({
    id: row.interaction_id,
    owner_key: row.owner_key,
    person_id: row.person_id,
    version: row.version,
    occurred_at: row.occurred_at,
    summary: row.summary,
    channel: row.channel,
    follow_up_on: row.follow_up_on,
    follow_up_status: row.follow_up_status,
    follow_up_snoozed_until: row.follow_up_snoozed_until,
    follow_up_completed_at: row.follow_up_completed_at,
    source_item_id: row.source_item_id,
    source_item_version: row.source_item_version,
    created_at: timestamps?.createdAt ?? row.recorded_at,
    updated_at: timestamps?.updatedAt ?? row.recorded_at,
  });
}

function actionRequest(input: FollowUpActionInput) {
  const allowed = new Set([
    "ownerKey",
    "personId",
    "interactionId",
    "requestId",
    "version",
    "expectedFollowUpOn",
    "expectedSnoozedUntil",
    "action",
    "until",
    "followUpOn",
  ]);
  if (
    Object.keys(input as unknown as Record<string, unknown>).some(
      (key) => !allowed.has(key),
    )
  )
    throw new InteractionInputError("Follow-up action has unsupported fields.");
  if (
    input.action === "snooze" &&
    (input.until == null || input.followUpOn != null)
  )
    throw new InteractionInputError("Snooze requires only until.");
  if (
    input.action === "reschedule" &&
    (input.followUpOn == null || input.until != null)
  )
    throw new InteractionInputError("Reschedule requires only followUpOn.");
  if (
    input.action === "complete" &&
    (input.until != null || input.followUpOn != null)
  )
    throw new InteractionInputError("Complete accepts no requested date.");
  return {
    ownerKey: input.ownerKey ?? "local",
    personId: input.personId,
    interactionId: input.interactionId,
    requestId: input.requestId,
    action: input.action,
    expectedVersion: input.version,
    expectedFollowUpOn: input.expectedFollowUpOn,
    expectedSnoozedUntil: input.expectedSnoozedUntil,
    requestedFollowUpOn:
      input.action === "reschedule" ? (input.followUpOn ?? null) : null,
    requestedSnoozedUntil:
      input.action === "snooze" ? (input.until ?? null) : null,
  };
}

function assertOwner(ownerKey: string | undefined) {
  if ((ownerKey ?? "local") !== "local")
    throw new InteractionInputError("Follow-ups are local-owner only.");
  return "local";
}

async function readReceipt(
  tx: SqlClient,
  requestId: string,
) {
  const [row] = await tx`
    SELECT * FROM person_follow_up_actions WHERE request_id=${requestId}
  `;
  return row ?? null;
}

function replayRecord(row: Record<string, unknown>) {
  return {
    requestId: String(row.request_id),
    ownerKey: String(row.owner_key),
    personId: String(row.person_id),
    interactionId: String(row.interaction_id),
    payloadHash: String(row.payload_hash),
    resultingVersion: Number(row.resulting_version),
    resultChecksum: String(row.result_checksum),
  };
}

export async function applyFollowUpAction(
  input: FollowUpActionInput,
): Promise<FollowUpActionResult | null> {
  const ownerKey = assertOwner(input.ownerKey);
  const request = actionRequest(input);
  const sql = getDb().sql;
  return sql.begin(async (tx) => {
    await tx.unsafe("SET LOCAL momentum.follow_up_writer='m25'");
    const [person] = await tx`
      SELECT id FROM people WHERE id=${input.personId} AND owner_key=${ownerKey}
      FOR UPDATE
    `;
    if (!person) return null;
    const current = await readInteraction(
      tx,
      input.interactionId,
      ownerKey,
      true,
    );
    if (!current || current.personId !== input.personId) return null;

    const receipt = await readReceipt(tx, input.requestId);
    if (receipt) {
      const snapshot = await readSnapshot(
        tx,
        String(receipt.interaction_id),
        ownerKey,
        Number(receipt.resulting_version),
        {
          createdAt: timestamp(receipt.result_created_at),
          updatedAt: timestamp(receipt.result_updated_at),
        },
      );
      if (!snapshot)
        throw new Error("Follow-up replay snapshot is missing.");
      try {
        const replay = replayFollowUpAction({
          record: replayRecord(receipt),
          request,
          resultSnapshot: snapshot,
        });
        return {
          interaction: snapshot,
          requestId: String(receipt.request_id),
          action: String(receipt.action) as FollowUpAction,
          resultingVersion: Number(receipt.resulting_version),
          payloadHash: String(receipt.payload_hash),
          resultChecksum: String(receipt.result_checksum),
          replayed: replay.replayed,
        };
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error as { code?: string }).code === "request-conflict"
        )
          throw new InteractionConflictError("request_conflict");
        throw error;
      }
    }

    if (current.version !== input.version)
      throw new InteractionConflictError("version_conflict");
    const [clock] = await tx`
      SELECT CURRENT_DATE::text AS current_date,
             CURRENT_TIMESTAMP AS completed_at
    `;
    const now = timestamp(clock.completed_at);
    const transition = transitionFollowUp({
      current: { ...current, updatedAt: now },
      currentDate: String(clock.current_date),
      completedAt: now,
      ...request,
    });
    const next = transition.next as FollowUpInteraction;
    await tx`
      INSERT INTO person_interaction_versions
        (id, owner_key, interaction_id, version, occurred_at, summary, channel,
         follow_up_on, follow_up_status, follow_up_snoozed_until,
         follow_up_completed_at, source_item_id, source_item_version, recorded_at)
      VALUES
        (gen_random_uuid(), ${ownerKey}, ${next.id}, ${next.version},
         ${next.occurredAt}, ${next.summary}, ${next.channel}, ${next.followUpOn},
         ${next.followUpStatus}, ${next.followUpSnoozedUntil},
         ${next.followUpCompletedAt}, ${next.sourceItemId},
         ${next.sourceItemVersion}, ${now})
    `;
    // Receipt insertion intentionally precedes the projection update. The
    // database trigger checks the direct-writer fence against expected_version;
    // the projection update below retains the DAL CAS and commits atomically.
    await tx`
      INSERT INTO person_follow_up_actions
        (id, owner_key, person_id, interaction_id, request_id, action,
         expected_version, expected_follow_up_on, expected_snoozed_until,
         requested_follow_up_on, requested_snoozed_until, resulting_version,
         from_status, to_status, from_follow_up_on, to_follow_up_on,
         snoozed_until, payload_hash, result_checksum, result_created_at,
         result_updated_at, recorded_at)
      VALUES
        (gen_random_uuid(), ${ownerKey}, ${input.personId}, ${next.id},
         ${input.requestId}, ${input.action}, ${input.version},
         ${request.expectedFollowUpOn}, ${request.expectedSnoozedUntil},
         ${request.requestedFollowUpOn}, ${request.requestedSnoozedUntil},
         ${next.version}, ${current.followUpStatus}, ${next.followUpStatus},
         ${current.followUpOn}, ${next.followUpOn}, ${next.followUpSnoozedUntil},
         ${transition.payloadHash}, ${transition.resultChecksum},
         ${next.createdAt}, ${next.updatedAt}, ${now})
    `;
    await tx`
      UPDATE person_interactions
      SET follow_up_on=${next.followUpOn},
          follow_up_status=${next.followUpStatus},
          follow_up_snoozed_until=${next.followUpSnoozedUntil},
          follow_up_completed_at=${next.followUpCompletedAt},
          version=${next.version}, updated_at=${now}
      WHERE id=${input.interactionId}
        AND owner_key=${ownerKey}
        AND person_id=${input.personId}
        AND version=${input.version}
    `;
    const result = await readInteraction(tx, next.id, ownerKey);
    if (!result || followUpResultChecksum(result) !== transition.resultChecksum)
      throw new Error("Follow-up result checksum failed after commit writes.");
    return {
      interaction: result,
      requestId: input.requestId,
      action: input.action,
      resultingVersion: next.version,
      payloadHash: transition.payloadHash,
      resultChecksum: transition.resultChecksum,
      replayed: false,
    };
  });
}

export async function listFollowUps({
  ownerKey,
  view = "all",
  limit = 25,
}: {
  ownerKey?: string;
  view?: FollowUpListView;
  limit?: number;
} = {}): Promise<FollowUpListRow[]> {
  const key = assertOwner(ownerKey);
  if (!["all", "overdue", "today", "upcoming"].includes(view))
    throw new InteractionInputError("Unsupported follow-up view.");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
    throw new InteractionInputError("Follow-up limit is outside its bound.");
  return getDb().sql.begin(async (tx) => {
    const [clock] = await tx`SELECT CURRENT_DATE::text AS current_date`;
    const today = String(clock.current_date);
    const rows =
      view === "overdue"
        ? await tx`
            SELECT i.*, p.display_name
            FROM person_interactions i JOIN people p
              ON p.id=i.person_id AND p.owner_key=i.owner_key
            WHERE i.owner_key=${key}
              AND i.follow_up_status IN ('pending','snoozed')
              AND (i.follow_up_status='pending' OR i.follow_up_snoozed_until <= ${today})
              AND i.follow_up_on < ${today}
            ORDER BY i.follow_up_on, i.person_id, i.id LIMIT ${limit}
          `
        : view === "today"
          ? await tx`
              SELECT i.*, p.display_name
              FROM person_interactions i JOIN people p
                ON p.id=i.person_id AND p.owner_key=i.owner_key
              WHERE i.owner_key=${key}
                AND i.follow_up_status IN ('pending','snoozed')
                AND (i.follow_up_status='pending' OR i.follow_up_snoozed_until <= ${today})
                AND i.follow_up_on = ${today}
              ORDER BY i.follow_up_on, i.person_id, i.id LIMIT ${limit}
            `
          : view === "upcoming"
            ? await tx`
                SELECT i.*, p.display_name
                FROM person_interactions i JOIN people p
                  ON p.id=i.person_id AND p.owner_key=i.owner_key
                WHERE i.owner_key=${key}
                  AND i.follow_up_status IN ('pending','snoozed')
                  AND (i.follow_up_status='pending' OR i.follow_up_snoozed_until <= ${today})
                  AND i.follow_up_on > ${today}
                ORDER BY i.follow_up_on, i.person_id, i.id LIMIT ${limit}
              `
            : await tx`
                SELECT i.*, p.display_name
                FROM person_interactions i JOIN people p
                  ON p.id=i.person_id AND p.owner_key=i.owner_key
                WHERE i.owner_key=${key}
                  AND i.follow_up_status IN ('pending','snoozed')
                  AND (i.follow_up_status='pending' OR i.follow_up_snoozed_until <= ${today})
                ORDER BY CASE
                  WHEN i.follow_up_on < ${today} THEN 0
                  WHEN i.follow_up_on = ${today} THEN 1
                  ELSE 2 END,
                  i.follow_up_on, i.person_id, i.id LIMIT ${limit}`;
    const typedRows = rows as Array<Record<string, unknown>>;
    const safe = listPureFollowUps(
      typedRows.map((row) => ({
        ...row,
        id: String(row.id),
        ownerKey: String(row.owner_key),
        personId: String(row.person_id),
        version: Number(row.version),
        followUpOn: String(row.follow_up_on),
        followUpStatus: String(row.follow_up_status),
        followUpSnoozedUntil: dateValue(row.follow_up_snoozed_until),
        followUpCompletedAt: null,
      })),
      { currentDate: today, view, limit },
    );
    const names = new Map(
      typedRows.map((row) => [String(row.id), String(row.display_name)]),
    );
    return safe.map((row) => ({
      ...row,
      personDisplayName: names.get(row.id) ?? "",
    })) as FollowUpListRow[];
  });
}
