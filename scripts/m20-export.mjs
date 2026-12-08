import { createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  lstat,
  realpath,
  writeFile,
} from "node:fs/promises";
import { dirname, join, parse, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJson } from "./m20-canonical-json.mjs";
import { streamFileDigest } from "./m20-stream.mjs";
export { canonicalJson } from "./m20-canonical-json.mjs";
export {
  assertFreeBytes,
  copyFileVerified,
  freeBytes,
  readUtf8Lines,
  streamFileDigest,
  writeUtf8Lines,
} from "./m20-stream.mjs";

export const FORMAT = "momentum-portable-export";
export const SCHEMA_VERSION = 3;
// Habit records were added as a new portable record family after schema v3.
// Keep v3 as the default workspace contract so existing exports remain byte
// compatible, while allowing habit-bearing bundles to opt into v4.
export const HABIT_SCHEMA_VERSION = 4;
// Recurring task records extend the habit portable contract without changing
// the bytes or acceptance rules of v2-v4 bundles.
export const RECURRING_TASK_SCHEMA_VERSION = 5;
export const LEGACY_SCHEMA_VERSION = 2;
export const COMPLETION_TRAIL_SCHEMA_VERSION = 1;
export const COMPLETION_TRAIL_MAX_BYTES = 64 * 1024;
export const COMPLETION_TRAIL_MAX_QUESTS = 24;
export const COMPLETION_TRAIL_MAX_DECISIONS = 8;
export const RECORD_ORDER = [
  "project",
  "content_item",
  "milestone",
  "quest",
  "quest_prerequisite",
  "source_link",
  "project_event",
  "companion",
  "attempt",
  "run_event",
  "artifact",
  "attachment",
];
export const NOTE_RELATION_RECORD_ORDER = [...RECORD_ORDER, "note_relation"];
export const HABIT_RECORD_ORDER = [
  ...NOTE_RELATION_RECORD_ORDER,
  "habit",
  "habit_check_in",
];
export const RECURRING_TASK_RECORD_ORDER = [
  ...HABIT_RECORD_ORDER,
  "quest_group",
  "recurring_task",
  "recurring_task_occurrence",
];

export function recordOrderForSchema(schemaVersion) {
  if (schemaVersion === LEGACY_SCHEMA_VERSION) return RECORD_ORDER;
  if (schemaVersion === SCHEMA_VERSION) return NOTE_RELATION_RECORD_ORDER;
  if (schemaVersion === HABIT_SCHEMA_VERSION) return HABIT_RECORD_ORDER;
  if (schemaVersion === RECURRING_TASK_SCHEMA_VERSION)
    return RECURRING_TASK_RECORD_ORDER;
  throw new Error("unsupported manifest contract");
}

const RECORD_FIELDS = {
  project: [
    "id",
    "requestId",
    "name",
    "description",
    "state",
    "archivedFromState",
    "lastDecision",
    "nextAction",
    "checkpointAt",
    "createdAt",
    "updatedAt",
    "version",
  ],
  content_item: [
    "id",
    "requestId",
    "kind",
    "title",
    "body",
    "originalUrl",
    "originalBody",
    "tags",
    "status",
    "capturedAt",
    "archivedAt",
    "createdAt",
    "updatedAt",
    "version",
  ],
  milestone: [
    "id",
    "requestId",
    "projectId",
    "title",
    "position",
    "completedAt",
    "version",
  ],
  quest: [
    "id",
    "requestId",
    "projectId",
    "title",
    "notes",
    "estimateMinutes",
    "status",
    "blockedReason",
    "sourceItemId",
    "createdAt",
    "updatedAt",
    "version",
  ],
  quest_group: [
    "id",
    "requestId",
    "projectId",
    "title",
    "notes",
    "legacyRootTaskId",
    "createdAt",
    "updatedAt",
    "version",
  ],
  quest_prerequisite: [
    "id",
    "requestId",
    "projectId",
    "questId",
    "prerequisiteQuestId",
    "version",
    "createdAt",
    "removedAt",
    "removeRequestId",
  ],
  source_link: ["id", "targetType", "targetId", "itemId", "createdAt"],
  project_event: ["id", "projectId", "eventType", "payload", "createdAt"],
  companion: [
    "id",
    "templateId",
    "name",
    "role",
    "purpose",
    "instructions",
    "specialties",
    "version",
    "createdAt",
    "updatedAt",
  ],
  attempt: [
    "id",
    "requestId",
    "previousRunId",
    "runKind",
    "questId",
    "contentItemId",
    "agentId",
    "scenario",
    "status",
    "reviewState",
    "adapterId",
    "model",
    "harnessVersion",
    "scope",
    "reviewDecisions",
    "version",
    "createdAt",
    "updatedAt",
    "startedAt",
    "finishedAt",
  ],
  run_event: [
    "id",
    "runId",
    "sequence",
    "type",
    "payload",
    "requestId",
    "createdAt",
  ],
  artifact: ["id", "runId", "body", "bodySha256", "createdAt", "provenance"],
  attachment: ["id", "path", "sha256", "size", "mediaType", "sourceRefs"],
  habit: [
    "id",
    "requestId",
    "title",
    "weekdays",
    "state",
    "archivedAt",
    "createdAt",
    "updatedAt",
    "version",
  ],
  habit_check_in: [
    "id",
    "habitId",
    "checkInDate",
    "completed",
    "createdAt",
    "updatedAt",
    "version",
  ],
  recurring_task: [
    "id", "requestId", "title", "projectId", "questGroupId",
    "legacyRecurrenceId", "legacyTemplateId", "legacyTemplateVersion",
    "timezone", "startDate", "endDate", "frequency", "scheduleInterval",
    "weekdays", "monthDay", "dueOffsetDays", "state", "archivedFromState",
    "archivedAt", "lastSatisfiedOn", "version", "createdAt", "updatedAt",
  ],
  recurring_task_occurrence: [
    "id", "recurringTaskId", "occurrenceKey", "scheduledOn", "dueOn",
    "state", "completedAt", "version", "createdAt", "updatedAt",
  ],
};

// Schema v2 bundles were written before Library context and review metadata
// were retired. They remain readable so restore can verify the signed bytes
// before dropping those fields at the portability boundary.
const LEGACY_CONTENT_ITEM_FIELDS = [
  "id",
  "requestId",
  "kind",
  "title",
  "body",
  "originalUrl",
  "userComment",
  "originalBody",
  "originalUserComment",
  "tags",
  "status",
  "capturedAt",
  "archivedAt",
  "createdAt",
  "updatedAt",
  "version",
];

const NOTE_RELATION_FIELDS = [
  "id",
  "requestId",
  "callerId",
  "importId",
  "sourceItemId",
  "sourceVersion",
  "sourceChecksum",
  "occurrenceLocator",
  "rawTarget",
  "rawFragment",
  "rawLabel",
  "relationType",
  "targetItemId",
  "targetStatus",
  "anchorStatus",
  "targetCandidateIds",
  "relationStatus",
  "retiredAt",
  "createdAt",
  "updatedAt",
  "version",
];

const GROUPED_QUEST_FIELDS = [
  ...RECORD_FIELDS.quest,
  "parentQuestId",
  "milestoneId",
];

const MEDIA_ATTACHMENT_FIELDS = [
  "id",
  "path",
  "sha256",
  "size",
  "mediaType",
  "sourceRefs",
  "sourceKey",
  "originalReference",
  "sourceMediaType",
  "detectedMediaType",
  "checksumSha256",
  "byteSize",
  "position",
  "caption",
];

const SCOPE_FIELDS = [
  "kind",
  "contentItemId",
  "goal",
  "questTitle",
  "questNotes",
  "items",
  "sourcePreviewIds",
  "sourcePreviewChecksums",
  "sourcePreview",
  "unresolvedSources",
  "revisionNote",
];
const SCOPE_ITEM_FIELDS = ["id", "version", "title", "body", "bodySha256"];
const SOURCE_FIELDS = ["id", "version", "title", "body", "checksum"];
const CITATION_FIELDS = [
  "marker",
  "offset",
  "sourceIndex",
  "sourceId",
  "sourceVersion",
  "sourceChecksum",
  "status",
  "claimVerified",
];
const REVIEW_FIELDS = ["type", "at", "note", "resultRunId"];
const ATTACHMENT_REF_FIELDS = ["type", "id", "field"];
const EVENT_PAYLOAD_FIELDS = {
  project_created: ["name"],
  project_state_changed: [
    "from",
    "to",
    "name",
    "descriptionChanged",
    "priority",
    "targetWindow",
  ],
  project_resumed: [
    "from",
    "to",
    "name",
    "descriptionChanged",
    "priority",
    "targetWindow",
  ],
  checkpoint_saved: [],
  milestone_updated: ["milestoneId", "title", "completed"],
  simulation_accepted: ["title", "questId", "runId"],
  run_accepted: ["title", "questId", "runId"],
  quest_updated: [
    "questId",
    "title",
    "status",
    "projectId",
    "parentQuestId",
    "milestoneId",
  ],
  quest_moved_in: [
    "questId",
    "title",
    "status",
    "projectId",
    "parentQuestId",
    "milestoneId",
  ],
  quest_moved_out: ["questId", "title"],
};
const RUN_EVENT_PAYLOAD_FIELDS = {
  accepted: ["command"],
  discarded: ["command"],
  changes_requested: ["command", "note", "resultRunId"],
  retry_requested: ["command", "resultRunId"],
  retry: ["command"],
  revise: ["command"],
};
const TIMESTAMP_FIELDS = new Set([
  "checkpointAt",
  "createdAt",
  "updatedAt",
  "capturedAt",
  "archivedAt",
  "completedAt",
  "startedAt",
  "finishedAt",
  "at",
]);

const ids = {
  project: "00000000-0000-4000-8000-000000000001",
  item: "00000000-0000-4000-8000-000000000002",
  milestone: "00000000-0000-4000-8000-000000000003",
  quest: "00000000-0000-4000-8000-000000000004",
  prerequisiteQuest: "00000000-0000-4000-8000-000000000010",
  event: "00000000-0000-4000-8000-000000000005",
  checkpointEvent: "00000000-0000-4000-8000-000000000006",
  agent: "b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a04",
  priorRun: "00000000-0000-4000-8000-000000000008",
  run: "00000000-0000-4000-8000-000000000009",
  priorArtifact: "00000000-0000-4000-8000-00000000000a",
  artifact: "00000000-0000-4000-8000-00000000000b",
  prerequisite: "00000000-0000-4000-8000-00000000000c",
  prerequisiteEvent: "00000000-0000-4000-8000-00000000000d",
  priorReviewEvent: "00000000-0000-4000-8000-00000000000e",
  acceptedReviewEvent: "00000000-0000-4000-8000-00000000000f",
  completionEvent: "00000000-0000-4000-8000-000000000011",
  questCompletionEvent: "00000000-0000-4000-8000-000000000012",
  legacyCompletionEvent: "00000000-0000-4000-8000-000000000013",
  regroupedMilestone: "00000000-0000-4000-8000-000000000017",
  noteSource: "00000000-0000-4000-8000-000000000030",
  noteTarget: "00000000-0000-4000-8000-000000000031",
  noteCandidate: "00000000-0000-4000-8000-000000000032",
  relationResolved: "00000000-0000-4000-8000-000000000033",
  relationAmbiguous: "00000000-0000-4000-8000-000000000034",
  relationUnresolved: "00000000-0000-4000-8000-000000000035",
  relationRetired: "00000000-0000-4000-8000-000000000036",
};

const timestamps = {
  created: "2026-01-02T03:04:05.123456Z",
  updated: "2026-01-03T03:04:05.123456Z",
  captured: "2026-01-01T03:04:05.123456Z",
  checkpoint: "2026-01-03T02:04:05.123456Z",
  priorRun: "2026-01-02T04:04:05.123456Z",
  run: "2026-01-03T04:04:05.123456Z",
  priorDecision: "2026-01-02T05:04:05.123456Z",
  accepted: "2026-01-03T05:04:05.123456Z",
};

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function assertExactKeys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} must be an object`);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (canonicalJson(actual) !== canonicalJson(wanted))
    throw new Error(`${label} has an unsupported or missing field`);
}

function assertAllowedKeys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} must be an object`);
  const allowed = new Set(expected);
  if (Object.keys(value).some((key) => !allowed.has(key)))
    throw new Error(`${label} has an unsupported field`);
}

function assertIso(value, label) {
  if (value === null) return;
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) ||
    Number.isNaN(Date.parse(value))
  ) {
    throw new Error(`${label} must be an exact UTC ISO timestamp`);
  }
}

function assertTrailTimestamp(value, label) {
  if (value === null) throw new Error(`${label} requires a timestamp`);
  assertIso(value, label);
}

function matchesTrailTimestamp(observed, canonical) {
  if (observed === canonical) return true;
  // Version 1 snapshots observe timestamps through JavaScript Date.
  return (
    canonical !== null &&
    /\.\d{3}Z$/.test(observed) &&
    new Date(canonical).toISOString() === observed
  );
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COMPLETION_DECISION_TYPES = new Set([
  "accepted",
  "discarded",
  "changes_requested",
  "retry_requested",
  "retry",
  "revise",
]);

function assertUuid(value, label) {
  if (typeof value !== "string" || !UUID_PATTERN.test(value))
    throw new Error(`${label} must be a UUID`);
}

function assertString(value, label, { nonEmpty = false } = {}) {
  if (typeof value !== "string" || (nonEmpty && value.length === 0))
    throw new Error(`${label} must be a${nonEmpty ? " non-empty" : ""} string`);
}

function assertPositiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error(`${label} must be a positive integer`);
}

function assertTransition(value, label, { nullable = false } = {}) {
  assertExactKeys(value, ["from", "to"], label);
  if (nullable) {
    if (value.from !== null && typeof value.from !== "string")
      throw new Error(`${label}.from must be a string or null`);
    if (value.to !== null && typeof value.to !== "string")
      throw new Error(`${label}.to must be a string or null`);
  } else {
    assertString(value.from, `${label}.from`);
    assertString(value.to, `${label}.to`);
  }
}

function validateCompletionTrailPayload(value, label = "completionTrail") {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} must be an object`);
  const trail = value;
  const trailKeys = [
    "schemaVersion",
    "completionEventId",
    "milestoneId",
    "milestoneVersion",
    "completedAt",
    "project",
    "quests",
    "omitted",
  ];
  if (Object.hasOwn(trail, "checkpoint")) trailKeys.push("checkpoint");
  assertExactKeys(trail, trailKeys, label);
  if (trail.schemaVersion !== COMPLETION_TRAIL_SCHEMA_VERSION)
    throw new Error(`${label} schema version is unsupported`);
  assertUuid(trail.completionEventId, `${label}.completionEventId`);
  assertUuid(trail.milestoneId, `${label}.milestoneId`);
  assertPositiveInteger(trail.milestoneVersion, `${label}.milestoneVersion`);
  assertTrailTimestamp(trail.completedAt, `${label}.completedAt`);
  assertExactKeys(trail.project, ["id", "version"], `${label}.project`);
  assertUuid(trail.project.id, `${label}.project.id`);
  assertPositiveInteger(trail.project.version, `${label}.project.version`);
  if (Object.hasOwn(trail, "checkpoint")) {
    assertExactKeys(
      trail.checkpoint,
      ["projectVersion", "savedAt", "lastDecision", "nextAction"],
      `${label}.checkpoint`,
    );
    assertPositiveInteger(
      trail.checkpoint.projectVersion,
      `${label}.checkpoint.projectVersion`,
    );
    assertTrailTimestamp(
      trail.checkpoint.savedAt,
      `${label}.checkpoint.savedAt`,
    );
    assertString(
      trail.checkpoint.lastDecision,
      `${label}.checkpoint.lastDecision`,
    );
    assertString(trail.checkpoint.nextAction, `${label}.checkpoint.nextAction`);
  }
  if (!Array.isArray(trail.quests))
    throw new Error(`${label}.quests must be an array`);
  if (trail.quests.length > COMPLETION_TRAIL_MAX_QUESTS)
    throw new Error(`${label}.quests exceeds the retained quest limit`);
  const questIds = new Set();
  for (const [index, quest] of trail.quests.entries()) {
    const questLabel = `${label}.quests[${index}]`;
    const questKeys = ["id", "version", "status", "membership", "decisions"];
    for (const optional of [
      "completionEventId",
      "acceptedArtifact",
      "provenance",
    ])
      if (Object.hasOwn(quest, optional)) questKeys.push(optional);
    assertExactKeys(quest, questKeys, questLabel);
    assertUuid(quest.id, `${questLabel}.id`);
    if (questIds.has(quest.id))
      throw new Error(`${label} has duplicate quest IDs`);
    questIds.add(quest.id);
    assertPositiveInteger(quest.version, `${questLabel}.version`);
    if (quest.status !== "done")
      throw new Error(`${questLabel}.status must be done`);
    assertExactKeys(
      quest.membership,
      ["milestoneId", "projectId"],
      `${questLabel}.membership`,
    );
    assertUuid(
      quest.membership.milestoneId,
      `${questLabel}.membership.milestoneId`,
    );
    assertUuid(
      quest.membership.projectId,
      `${questLabel}.membership.projectId`,
    );
    if (!Array.isArray(quest.decisions))
      throw new Error(`${questLabel}.decisions must be an array`);
    if (quest.decisions.length > COMPLETION_TRAIL_MAX_DECISIONS)
      throw new Error(
        `${questLabel}.decisions exceeds the retained decision limit`,
      );
    const decisionIds = new Set();
    for (const [decisionIndex, decision] of quest.decisions.entries()) {
      const decisionLabel = `${questLabel}.decisions[${decisionIndex}]`;
      const decisionKeys = ["eventId", "runId", "type", "at"];
      if (Object.hasOwn(decision, "requestId")) decisionKeys.push("requestId");
      assertExactKeys(decision, decisionKeys, decisionLabel);
      assertUuid(decision.eventId, `${decisionLabel}.eventId`);
      if (decisionIds.has(decision.eventId))
        throw new Error(`${questLabel} has duplicate decision IDs`);
      decisionIds.add(decision.eventId);
      assertUuid(decision.runId, `${decisionLabel}.runId`);
      if (!COMPLETION_DECISION_TYPES.has(decision.type))
        throw new Error(`${decisionLabel}.type is unsupported`);
      assertTrailTimestamp(decision.at, `${decisionLabel}.at`);
      if (Object.hasOwn(decision, "requestId"))
        assertUuid(decision.requestId, `${decisionLabel}.requestId`);
    }
    if (Object.hasOwn(quest, "completionEventId"))
      assertUuid(quest.completionEventId, `${questLabel}.completionEventId`);
    if (Object.hasOwn(quest, "acceptedArtifact")) {
      assertExactKeys(
        quest.acceptedArtifact,
        ["runId", "checksum", "createdAt"],
        `${questLabel}.acceptedArtifact`,
      );
      assertUuid(
        quest.acceptedArtifact.runId,
        `${questLabel}.acceptedArtifact.runId`,
      );
      if (!/^[a-f0-9]{64}$/.test(quest.acceptedArtifact.checksum))
        throw new Error(`${questLabel}.acceptedArtifact.checksum is invalid`);
      assertTrailTimestamp(
        quest.acceptedArtifact.createdAt,
        `${questLabel}.acceptedArtifact.createdAt`,
      );
    }
    if (Object.hasOwn(quest, "provenance")) {
      if (quest.provenance.status === "recorded") {
        assertExactKeys(
          quest.provenance,
          ["status", "sourceIds"],
          `${questLabel}.provenance`,
        );
        if (!Array.isArray(quest.provenance.sourceIds))
          throw new Error(
            `${questLabel}.provenance.sourceIds must be an array`,
          );
        for (const sourceId of quest.provenance.sourceIds)
          assertUuid(sourceId, `${questLabel}.provenance.sourceIds[]`);
        if (
          new Set(quest.provenance.sourceIds).size !==
          quest.provenance.sourceIds.length
        )
          throw new Error(`${questLabel}.provenance.sourceIds are duplicated`);
        const sorted = [...quest.provenance.sourceIds].sort();
        if (canonicalJson(sorted) !== canonicalJson(quest.provenance.sourceIds))
          throw new Error(`${questLabel}.provenance.sourceIds are not ordered`);
      } else if (quest.provenance.status === "missing") {
        assertExactKeys(
          quest.provenance,
          ["status", "reason"],
          `${questLabel}.provenance`,
        );
        assertString(
          quest.provenance.reason,
          `${questLabel}.provenance.reason`,
          {
            nonEmpty: true,
          },
        );
      } else {
        throw new Error(`${questLabel}.provenance.status is unsupported`);
      }
    }
  }
  assertExactKeys(
    trail.omitted,
    ["completedQuestCount", "decisionCount"],
    `${label}.omitted`,
  );
  if (
    !Number.isSafeInteger(trail.omitted.completedQuestCount) ||
    trail.omitted.completedQuestCount < 0 ||
    !Number.isSafeInteger(trail.omitted.decisionCount) ||
    trail.omitted.decisionCount < 0
  )
    throw new Error(`${label}.omitted counters are invalid`);
}

function validateProjectEventPayload(eventType, payload) {
  if (eventType === "checkpoint_saved") {
    if (Object.keys(payload).length === 0) return;
    assertExactKeys(
      payload,
      ["lastDecision", "nextAction"],
      `project_event.${eventType}.payload`,
    );
    assertString(
      payload.lastDecision,
      `project_event.${eventType}.payload.lastDecision`,
    );
    assertString(
      payload.nextAction,
      `project_event.${eventType}.payload.nextAction`,
    );
    return;
  }
  const allowed = EVENT_PAYLOAD_FIELDS[eventType];
  if (!allowed) throw new Error(`unsupported project event type ${eventType}`);
  if (eventType === "milestone_updated") {
    const keys = [...allowed];
    if (Object.hasOwn(payload, "completionTrail")) keys.push("completionTrail");
    assertExactKeys(payload, keys, `project_event.${eventType}.payload`);
    assertUuid(
      payload.milestoneId,
      `project_event.${eventType}.payload.milestoneId`,
    );
    assertTransition(payload.title, `project_event.${eventType}.payload.title`);
    assertExactKeys(
      payload.completed,
      ["from", "to"],
      `project_event.${eventType}.payload.completed`,
    );
    if (
      typeof payload.completed.from !== "boolean" ||
      typeof payload.completed.to !== "boolean"
    )
      throw new Error(
        `project_event.${eventType}.payload.completed must contain booleans`,
      );
    if (Object.hasOwn(payload, "completionTrail")) {
      if (!(!payload.completed.from && payload.completed.to))
        throw new Error(
          "completionTrail requires a false-to-true milestone transition",
        );
      validateCompletionTrailPayload(payload.completionTrail);
      const bytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
      if (bytes > COMPLETION_TRAIL_MAX_BYTES)
        throw new Error(
          `milestone_updated payload exceeds the ${COMPLETION_TRAIL_MAX_BYTES}-byte limit`,
        );
    }
    return;
  }
  if (["quest_updated", "quest_moved_in"].includes(eventType)) {
    assertExactKeys(payload, allowed, `project_event.${eventType}.payload`);
    assertUuid(payload.questId, `project_event.${eventType}.payload.questId`);
    assertTransition(payload.title, `project_event.${eventType}.payload.title`);
    assertTransition(
      payload.status,
      `project_event.${eventType}.payload.status`,
    );
    for (const key of ["projectId", "parentQuestId", "milestoneId"])
      assertTransition(
        payload[key],
        `project_event.${eventType}.payload.${key}`,
        { nullable: true },
      );
    return;
  }
  if (eventType === "quest_moved_out") {
    assertExactKeys(payload, allowed, `project_event.${eventType}.payload`);
    assertUuid(payload.questId, `project_event.${eventType}.payload.questId`);
    assertString(payload.title, `project_event.${eventType}.payload.title`);
    return;
  }
  assertExactKeys(payload, allowed, `project_event.${eventType}.payload`);
  if (eventType === "project_created")
    assertString(payload.name, `project_event.${eventType}.payload.name`);
  if (["simulation_accepted", "run_accepted"].includes(eventType)) {
    assertString(payload.title, `project_event.${eventType}.payload.title`);
    assertUuid(payload.questId, `project_event.${eventType}.payload.questId`);
    assertUuid(payload.runId, `project_event.${eventType}.payload.runId`);
  }
}

function validateRunEventPayload(type, payload) {
  if (!RUN_EVENT_PAYLOAD_FIELDS[type])
    throw new Error(`unsupported run event type ${type}`);
  if (Object.hasOwn(payload, "requestFingerprint")) {
    const { requestFingerprint, ...legacyPayload } = payload;
    if (
      typeof requestFingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(requestFingerprint)
    )
      throw new Error("invalid run request fingerprint");
    payload = legacyPayload;
  }
  const commandTypes = {
    accepted: "accept",
    discarded: "discard",
    retry: "retry",
    revise: "revise",
  };
  if (Object.hasOwn(commandTypes, type)) {
    const allowed = Object.hasOwn(payload, "note")
      ? ["command", "note"]
      : ["command"];
    assertExactKeys(payload, allowed, `run_event.${type}.payload`);
    if (payload.command !== commandTypes[type])
      throw new Error(`run_event.${type}.payload.command is invalid`);
    if (Object.hasOwn(payload, "note"))
      assertString(payload.note, `run_event.${type}.payload.note`);
    return;
  }
  const command = type === "changes_requested" ? "revise" : "retry";
  const allowed = Object.hasOwn(payload, "note")
    ? ["command", "note", "resultRunId"]
    : ["command", "resultRunId"];
  assertExactKeys(payload, allowed, `run_event.${type}.payload`);
  if (payload.command !== command)
    throw new Error(`run_event.${type}.payload.command is invalid`);
  if (
    type === "changes_requested" &&
    (typeof payload.note !== "string" || !payload.note.trim())
  )
    throw new Error(`run_event.${type}.payload.note is required`);
  if (Object.hasOwn(payload, "note"))
    assertString(payload.note, `run_event.${type}.payload.note`);
  assertUuid(payload.resultRunId, `run_event.${type}.payload.resultRunId`);
}

function validateTimestamps(value, path = "record") {
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      validateTimestamps(entry, `${path}[${index}]`),
    );
  } else if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (TIMESTAMP_FIELDS.has(key)) assertIso(entry, `${path}.${key}`);
      validateTimestamps(entry, `${path}.${key}`);
    }
  }
}

function parseString(text, index) {
  const start = index;
  index += 1;
  while (index < text.length) {
    const char = text[index++];
    if (char === "\\") index += 1;
    else if (char === '"') return [JSON.parse(text.slice(start, index)), index];
    else if (char < " ") throw new Error("control character in JSON string");
  }
  throw new Error("unterminated JSON string");
}

function scanJson(text) {
  let index = 0;
  const ws = () => {
    while (/[ \t\n]/.test(text[index] ?? "")) index += 1;
  };
  const value = () => {
    ws();
    const char = text[index];
    if (char === '"') return (index = parseString(text, index)[1]);
    if (char === "{") return object();
    if (char === "[") {
      index += 1;
      ws();
      if (text[index] === "]") return index + 1;
      while (true) {
        index = value();
        ws();
        if (text[index] === "]") return index + 1;
        if (text[index++] !== ",") throw new Error("invalid JSON array");
      }
    }
    if (text.startsWith("true", index)) return index + 4;
    if (text.startsWith("false", index)) return index + 5;
    if (text.startsWith("null", index)) return index + 4;
    const number = text
      .slice(index)
      .match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (number) return index + number[0].length;
    throw new Error("invalid JSON value");
  };
  const object = () => {
    index += 1;
    const keys = new Set();
    ws();
    if (text[index] === "}") return index + 1;
    while (true) {
      ws();
      if (text[index] !== '"')
        throw new Error("JSON object key must be a string");
      const [key, next] = parseString(text, index);
      if (keys.has(key)) throw new Error(`duplicate JSON key: ${key}`);
      keys.add(key);
      index = next;
      ws();
      if (text[index++] !== ":") throw new Error("invalid JSON object");
      index = value();
      ws();
      if (text[index] === "}") return index + 1;
      if (text[index++] !== ",") throw new Error("invalid JSON object");
    }
  };
  index = value();
  ws();
  if (index !== text.length) throw new Error("trailing JSON data");
}

function parseCanonicalLine(line) {
  scanJson(line);
  const parsed = JSON.parse(line);
  if (canonicalJson(parsed) !== line)
    throw new Error("noncanonical JSON record");
  return parsed;
}

function sourceChecksum(source) {
  return sha256(source.body);
}

export function provenance(body, scope) {
  const sources = scope.items.map((item) => ({
    id: item.id,
    version: item.version,
    title: item.title,
    body: item.body,
    checksum: sourceChecksum(item),
  }));
  const citations = [];
  const unknownMarkers = [];
  const markerPattern = /\[source[ \t]+([^\][\r\n]+)\]/gi;
  for (const match of body.matchAll(markerPattern)) {
    const token = match[1].trim();
    const sourceIndex = /^[1-9]\d*$/.test(token) ? Number(token) : Number.NaN;
    const source = sources[sourceIndex - 1];
    if (source) {
      citations.push({
        marker: match[0],
        offset: match.index,
        sourceIndex,
        sourceId: source.id,
        sourceVersion: source.version,
        sourceChecksum: source.checksum,
        status: "authorized_reference",
        claimVerified: false,
      });
    } else {
      const label =
        match[0].length > 128 ? `${match[0].slice(0, 125)}…` : match[0];
      if (!unknownMarkers.includes(label) && unknownMarkers.length < 32)
        unknownMarkers.push(label);
    }
  }
  return { sources, citations, unknownMarkers };
}

export function createSyntheticFixture() {
  const body = "A source preserved for the portable export fixture.";
  const item = {
    id: ids.item,
    requestId: "00000000-0000-4000-8000-000000000102",
    kind: "Link",
    title: "Synthetic source",
    body,
    originalUrl: "https://example.test/source",
    originalBody: null,
    tags: ["synthetic", "portable"],
    status: "active",
    capturedAt: timestamps.captured,
    archivedAt: null,
    createdAt: timestamps.created,
    updatedAt: timestamps.updated,
    version: 2,
  };
  const scope = {
    kind: "quest",
    goal: "Prepare the portable recovery proof.",
    questTitle: "Verify portable recovery",
    questNotes: "Follow the shared source and inspect the accepted draft.",
    items: [
      {
        id: item.id,
        version: item.version,
        title: item.title,
        body: item.body,
        bodySha256: sha256(item.body),
      },
    ],
    unresolvedSources: [
      {
        id: "00000000-0000-4000-8000-000000000099",
        version: 4,
        reason: "Unavailable in the source workspace.",
      },
    ],
    revisionNote: "Use the cited historical source version.",
  };
  const priorBody = "Initial draft based on [source 1].";
  const acceptedBody =
    "Accepted recovery draft based on [SOURCE 1]. Unknown [source 9].";
  const attachmentBytes = Buffer.from(
    "M20 synthetic attachment bytes\n",
    "utf8",
  );
  const attachmentSha256 = sha256(attachmentBytes);
  return {
    owner: "local",
    generatedAt: "2026-01-04T03:04:05.123456Z",
    projects: [
      {
        id: ids.project,
        requestId: "00000000-0000-4000-8000-000000000101",
        name: "Portable recovery project",
        description: "A deterministic synthetic project.",
        state: "paused",
        archivedFromState: null,
        lastDecision: "Keep the source and accepted draft together.",
        nextAction: "Open the restored quest.",
        checkpointAt: timestamps.checkpoint,
        createdAt: timestamps.created,
        updatedAt: timestamps.updated,
        version: 3,
      },
    ],
    contentItems: [item],
    milestones: [
      {
        id: ids.milestone,
        requestId: "00000000-0000-4000-8000-000000000103",
        projectId: ids.project,
        title: "Recovery proof",
        position: 0,
        completedAt: null,
        version: 1,
      },
    ],
    quests: [
      {
        id: ids.quest,
        requestId: "00000000-0000-4000-8000-000000000104",
        projectId: ids.project,
        title: "Verify portable recovery",
        notes: "Follow the shared source and inspect the accepted draft.",
        estimateMinutes: 20,
        status: "done",
        blockedReason: null,
        sourceItemId: ids.item,
        createdAt: timestamps.created,
        updatedAt: timestamps.updated,
        version: 2,
      },
      {
        id: ids.prerequisiteQuest,
        requestId: "00000000-0000-4000-8000-000000000110",
        projectId: ids.project,
        title: "Check the source snapshot",
        notes: "Confirm the source remains available.",
        estimateMinutes: 10,
        status: "done",
        blockedReason: null,
        sourceItemId: null,
        createdAt: timestamps.created,
        updatedAt: timestamps.updated,
        version: 1,
      },
    ],
    prerequisites: [
      {
        id: ids.prerequisite,
        requestId: "00000000-0000-4000-8000-000000000111",
        projectId: ids.project,
        questId: ids.quest,
        prerequisiteQuestId: ids.prerequisiteQuest,
        version: 1,
        createdAt: timestamps.created,
        removedAt: null,
        removeRequestId: null,
      },
    ],
    sourceLinks: [
      {
        id: `project:${ids.project}:item:${ids.item}`,
        targetType: "project",
        targetId: ids.project,
        itemId: ids.item,
        createdAt: timestamps.created,
      },
      {
        id: `quest:${ids.quest}:item:${ids.item}`,
        targetType: "quest",
        targetId: ids.quest,
        itemId: ids.item,
        createdAt: timestamps.created,
      },
    ],
    projectEvents: [
      {
        id: ids.event,
        projectId: ids.project,
        eventType: "project_created",
        payload: { name: "Portable recovery project" },
        createdAt: timestamps.created,
      },
      {
        id: ids.checkpointEvent,
        projectId: ids.project,
        eventType: "checkpoint_saved",
        payload: {
          lastDecision: "Keep the source and accepted draft together.",
          nextAction: "Open the restored quest.",
        },
        createdAt: timestamps.checkpoint,
      },
    ],
    companions: [
      {
        id: ids.agent,
        templateId: "sage",
        name: "Sage",
        role: "Planning companion",
        purpose: "Helps turn scattered thoughts into a gentle next step.",
        instructions: "Distill the supplied material into a useful reference.",
        specialties: ["Synthesis", "Knowledge organization"],
        version: 1,
        createdAt: timestamps.created,
        updatedAt: timestamps.updated,
      },
    ],
    attempts: [
      {
        id: ids.priorRun,
        requestId: "00000000-0000-4000-8000-000000000105",
        previousRunId: null,
        runKind: "quest",
        questId: ids.quest,
        contentItemId: null,
        agentId: ids.agent,
        scenario: "draft",
        status: "completed",
        reviewState: "changes_requested",
        adapterId: "fixture",
        model: "fixture/model",
        harnessVersion: "fixture-1",
        scope,
        reviewDecisions: [
          {
            type: "changes_requested",
            at: timestamps.priorDecision,
            note: "Cite the historical source version.",
            resultRunId: ids.run,
          },
        ],
        version: 2,
        createdAt: timestamps.priorRun,
        updatedAt: timestamps.priorDecision,
        startedAt: timestamps.priorRun,
        finishedAt: timestamps.priorDecision,
      },
      {
        id: ids.run,
        requestId: "00000000-0000-4000-8000-000000000106",
        previousRunId: ids.priorRun,
        runKind: "quest",
        questId: ids.quest,
        contentItemId: null,
        agentId: ids.agent,
        scenario: "draft",
        status: "completed",
        reviewState: "accepted",
        adapterId: "fixture",
        model: "fixture/model",
        harnessVersion: "fixture-1",
        scope,
        reviewDecisions: [
          {
            type: "accepted",
            at: timestamps.accepted,
            note: null,
            resultRunId: null,
          },
        ],
        version: 3,
        createdAt: timestamps.run,
        updatedAt: timestamps.accepted,
        startedAt: timestamps.run,
        finishedAt: timestamps.accepted,
      },
    ],
    artifacts: [
      {
        id: ids.priorArtifact,
        runId: ids.priorRun,
        body: priorBody,
        bodySha256: sha256(priorBody),
        createdAt: timestamps.priorDecision,
        provenance: provenance(priorBody, scope),
      },
      {
        id: ids.artifact,
        runId: ids.run,
        body: acceptedBody,
        bodySha256: sha256(acceptedBody),
        createdAt: timestamps.accepted,
        provenance: provenance(acceptedBody, scope),
      },
    ],
    runEvents: [
      {
        id: ids.priorReviewEvent,
        runId: ids.priorRun,
        sequence: 1,
        type: "changes_requested",
        payload: {
          command: "revise",
          note: "Cite the historical source version.",
          resultRunId: ids.run,
        },
        requestId: "00000000-0000-4000-8000-000000000107",
        createdAt: timestamps.priorDecision,
      },
      {
        id: ids.acceptedReviewEvent,
        runId: ids.run,
        sequence: 1,
        type: "accepted",
        payload: { command: "accept" },
        requestId: "00000000-0000-4000-8000-000000000108",
        createdAt: timestamps.accepted,
      },
    ],
    attachments: [
      {
        id: attachmentSha256,
        path: `attachments/${attachmentSha256}`,
        sha256: attachmentSha256,
        size: attachmentBytes.length,
        mediaType: "application/octet-stream",
        sourceRefs: [
          { type: "content_item", id: ids.item, field: "attachment" },
          { type: "artifact", id: ids.artifact, field: "supportingFile" },
        ],
        bytes: attachmentBytes,
      },
    ],
  };
}

export function createSyntheticCompletionTrailFixture({
  regroup = false,
  grouping = false,
  media = false,
  noteRelations = false,
} = {}) {
  const fixture = noteRelations
    ? createSyntheticNoteRelationFixture({ grouping, media })
    : grouping
      ? media
        ? createSyntheticGroupingMediaFixture()
        : createSyntheticGroupingFixture()
      : media
        ? createSyntheticMediaFixture()
        : createSyntheticFixture();
  const project = fixture.projects[0];
  const milestone = fixture.milestones[0];
  const quest = fixture.quests.find((row) => row.id === ids.quest);
  const acceptedArtifact = fixture.artifacts.find(
    (row) => row.runId === ids.run,
  );
  const acceptedRunEvent = fixture.runEvents.find(
    (row) => row.runId === ids.run && row.type === "accepted",
  );
  const legacyCompletion = {
    id: ids.legacyCompletionEvent,
    projectId: ids.project,
    eventType: "milestone_updated",
    payload: {
      milestoneId: ids.milestone,
      title: { from: milestone.title, to: milestone.title },
      completed: { from: false, to: true },
    },
    createdAt: "2026-01-03T03:04:05.123456Z",
  };
  const questCompletion = {
    id: ids.questCompletionEvent,
    projectId: ids.project,
    eventType: "run_accepted",
    payload: { title: quest.title, questId: ids.quest, runId: ids.run },
    createdAt: "2026-01-03T04:04:05.123456Z",
  };
  const completion = {
    id: ids.completionEvent,
    projectId: ids.project,
    eventType: "milestone_updated",
    payload: {
      milestoneId: ids.milestone,
      title: { from: milestone.title, to: milestone.title },
      completed: { from: false, to: true },
      completionTrail: {
        schemaVersion: COMPLETION_TRAIL_SCHEMA_VERSION,
        completionEventId: ids.completionEvent,
        milestoneId: ids.milestone,
        milestoneVersion: 2,
        completedAt: timestamps.accepted,
        project: { id: ids.project, version: project.version },
        checkpoint: {
          projectVersion: project.version,
          savedAt: project.checkpointAt,
          lastDecision: project.lastDecision,
          nextAction: project.nextAction,
        },
        quests: [
          {
            id: ids.quest,
            version: quest.version,
            status: "done",
            membership: { milestoneId: ids.milestone, projectId: ids.project },
            completionEventId: ids.questCompletionEvent,
            decisions: [
              {
                eventId: ids.acceptedReviewEvent,
                runId: ids.run,
                requestId: acceptedRunEvent.requestId,
                type: "accepted",
                at: acceptedRunEvent.createdAt,
              },
            ],
            acceptedArtifact: {
              runId: ids.run,
              checksum: acceptedArtifact.bodySha256,
              createdAt: acceptedArtifact.createdAt,
            },
            provenance: { status: "recorded", sourceIds: [ids.item] },
          },
        ],
        omitted: { completedQuestCount: 0, decisionCount: 0 },
      },
    },
    createdAt: timestamps.accepted,
  };
  fixture.milestones[0] = {
    ...milestone,
    completedAt: timestamps.accepted,
    version: 2,
  };
  fixture.projectEvents.push(legacyCompletion, questCompletion, completion);
  if (regroup) {
    fixture.projects[0] = {
      ...project,
      state: "archived",
      version: project.version + 1,
    };
    if (!grouping) fixture.prerequisites = [];
    const index = fixture.quests.findIndex((row) => row.id === ids.quest);
    if (grouping) {
      fixture.milestones.push({
        id: ids.regroupedMilestone,
        requestId: "00000000-0000-4000-8000-000000000118",
        projectId: ids.project,
        title: "Regrouped milestone",
        position: 1,
        completedAt: null,
        version: 1,
      });
    }
    fixture.quests[index] = {
      ...fixture.quests[index],
      title: "Regrouped historical quest",
      status: "ready",
      version: fixture.quests[index].version + 1,
      ...(grouping
        ? { milestoneId: ids.regroupedMilestone }
        : { projectId: null }),
    };
  }
  return fixture;
}

function mediaAttachment({
  id,
  bytes,
  sourceKey,
  originalReference,
  position,
  caption,
  sourceRefs,
  sourceMediaType = null,
}) {
  const checksum = sha256(bytes);
  const detectedMediaType = detectFixtureMediaType(bytes);
  return {
    id,
    path: `attachments/${checksum}`,
    sha256: checksum,
    size: bytes.length,
    mediaType: detectedMediaType,
    sourceRefs,
    sourceKey,
    originalReference,
    sourceMediaType,
    detectedMediaType,
    checksumSha256: checksum,
    byteSize: bytes.length,
    position,
    caption,
    bytes,
  };
}

export function createSyntheticMediaFixture() {
  const fixture = createSyntheticFixture();
  const jpeg = Buffer.from([255, 216, 255, 224, 77, 50, 52]);
  const heic = Buffer.from([
    0, 0, 0, 24, 102, 116, 121, 112, 104, 101, 105, 99, 77, 50, 52,
  ]);
  fixture.attachments = [
    mediaAttachment({
      id: "00000000-0000-4000-8000-000000000020",
      bytes: jpeg,
      sourceKey: "note:synthetic-gallery:0",
      originalReference: "attachments/gallery.jpg",
      position: 0,
      caption: "A caption with <special> & characters",
      sourceRefs: [{ type: "content_item", id: ids.item, field: "gallery[0]" }],
      sourceMediaType: "image/jpeg",
    }),
    mediaAttachment({
      id: "00000000-0000-4000-8000-000000000021",
      bytes: heic,
      sourceKey: "note:synthetic-gallery:1",
      originalReference: "attachments/gallery.heic",
      position: 1,
      caption: null,
      sourceRefs: [{ type: "content_item", id: ids.item, field: "gallery[1]" }],
      sourceMediaType: "image/heic",
    }),
    mediaAttachment({
      id: "00000000-0000-4000-8000-000000000022",
      bytes: jpeg,
      sourceKey: "note:synthetic-gallery:2",
      originalReference: "attachments/gallery.jpg",
      position: 2,
      caption: "Intentional duplicate reference",
      sourceRefs: [{ type: "content_item", id: ids.item, field: "gallery[2]" }],
      sourceMediaType: "image/jpeg",
    }),
  ];
  return fixture;
}

export function createSyntheticGroupingFixture() {
  const fixture = createSyntheticFixture();
  return withSyntheticGrouping(fixture);
}

export function createSyntheticGroupingMediaFixture() {
  return withSyntheticGrouping(createSyntheticMediaFixture());
}

export function createSyntheticNoteRelationFixture({
  grouping = false,
  media = false,
} = {}) {
  const fixture = media
    ? createSyntheticMediaFixture()
    : createSyntheticFixture();
  if (grouping) withSyntheticGrouping(fixture);
  const noteSourceBody =
    [
      "[[Target note#Garden|read this]]",
      "[[Missing|unknown]]",
      ...Array(7).fill(""),
      "[[Alias|maybe]]",
    ].join("\n") + "\n";
  fixture.contentItems.push(
    {
      id: ids.noteSource,
      requestId: "00000000-0000-4000-8000-000000000120",
      kind: "Note",
      title: "Relation source",
      body: noteSourceBody,
      originalUrl: null,
      originalBody: null,
      tags: ["synthetic", "relations"],
      status: "archived",
      capturedAt: timestamps.captured,
      archivedAt: timestamps.accepted,
      createdAt: timestamps.created,
      updatedAt: timestamps.accepted,
      version: 4,
    },
    {
      id: ids.noteTarget,
      requestId: "00000000-0000-4000-8000-000000000121",
      kind: "Note",
      title: "Target note",
      body: "# Garden\nA preserved target.\n^garden-block\n",
      originalUrl: null,
      originalBody: null,
      tags: ["synthetic", "target"],
      status: "archived",
      capturedAt: timestamps.captured,
      archivedAt: timestamps.accepted,
      createdAt: timestamps.created,
      updatedAt: timestamps.accepted,
      version: 3,
    },
    {
      id: ids.noteCandidate,
      requestId: "00000000-0000-4000-8000-000000000122",
      kind: "Note",
      title: "Alias candidate",
      body: "# Garden\nA second candidate.\n",
      originalUrl: null,
      originalBody: null,
      tags: ["synthetic", "candidate"],
      status: "active",
      capturedAt: timestamps.captured,
      archivedAt: null,
      createdAt: timestamps.created,
      updatedAt: timestamps.updated,
      version: 1,
    },
  );
  const sourceChecksum = sha256(noteSourceBody);
  const historicalSourceChecksum = sha256(
    "[[Target note#Garden|read this]]\n[[Alias|maybe]]\n",
  );
  fixture.noteRelations = [
    {
      id: ids.relationResolved,
      requestId: "00000000-0000-4000-8000-000000000130",
      callerId: "fixture:relation:resolved",
      importId: "m23-fixture",
      sourceItemId: ids.noteSource,
      sourceVersion: 4,
      sourceChecksum,
      occurrenceLocator: "line:1:0",
      rawTarget: "Target note",
      rawFragment: "Garden",
      rawLabel: "read this",
      relationType: "link",
      targetItemId: ids.noteTarget,
      targetStatus: "resolved",
      anchorStatus: "resolved",
      targetCandidateIds: [],
      relationStatus: "active",
      retiredAt: null,
      createdAt: timestamps.created,
      updatedAt: timestamps.updated,
      version: 1,
    },
    {
      id: ids.relationAmbiguous,
      requestId: "00000000-0000-4000-8000-000000000131",
      callerId: "fixture:relation:ambiguous",
      importId: "m23-fixture",
      sourceItemId: ids.noteSource,
      sourceVersion: 4,
      sourceChecksum,
      occurrenceLocator: "line:10:0",
      rawTarget: "Alias",
      rawFragment: null,
      rawLabel: "maybe",
      relationType: "link",
      targetItemId: null,
      targetStatus: "ambiguous",
      anchorStatus: "none",
      targetCandidateIds: [ids.noteTarget, ids.noteCandidate],
      relationStatus: "active",
      retiredAt: null,
      createdAt: timestamps.created,
      updatedAt: timestamps.updated,
      version: 1,
    },
    {
      id: ids.relationUnresolved,
      requestId: "00000000-0000-4000-8000-000000000132",
      callerId: "fixture:relation:unresolved",
      importId: "m23-fixture",
      sourceItemId: ids.noteSource,
      sourceVersion: 4,
      sourceChecksum,
      occurrenceLocator: "line:2:0",
      rawTarget: "Missing",
      rawFragment: "section",
      rawLabel: "unknown",
      relationType: "embed",
      targetItemId: null,
      targetStatus: "unresolved",
      anchorStatus: "missing",
      targetCandidateIds: [],
      relationStatus: "active",
      retiredAt: null,
      createdAt: timestamps.created,
      updatedAt: timestamps.updated,
      version: 1,
    },
    {
      id: ids.relationRetired,
      requestId: "00000000-0000-4000-8000-000000000133",
      callerId: "fixture:relation:retired",
      importId: "m23-fixture",
      sourceItemId: ids.noteSource,
      sourceVersion: 3,
      sourceChecksum: historicalSourceChecksum,
      occurrenceLocator: "line:1:0",
      rawTarget: "Target note",
      rawFragment: null,
      rawLabel: "old link",
      relationType: "link",
      targetItemId: ids.noteTarget,
      targetStatus: "resolved",
      anchorStatus: "none",
      targetCandidateIds: [],
      relationStatus: "retired",
      retiredAt: timestamps.accepted,
      createdAt: timestamps.created,
      updatedAt: timestamps.accepted,
      version: 2,
    },
  ];
  return fixture;
}

function withSyntheticGrouping(fixture) {
  fixture.quests = fixture.quests.map((quest) => ({
    ...quest,
    parentQuestId: quest.id === ids.quest ? ids.prerequisiteQuest : null,
    milestoneId: ids.milestone,
  }));
  return fixture;
}

export function detectFixtureMediaType(bytes) {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
    return "image/jpeg";
  if (
    bytes.length >= 12 &&
    Buffer.from(bytes.subarray(4, 8)).toString() === "ftyp"
  ) {
    const brand = Buffer.from(bytes.subarray(8, 12)).toString();
    return ["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(brand)
      ? "image/heic"
      : "video/mp4";
  }
  if (
    bytes.length >= 8 &&
    Buffer.from(bytes.subarray(0, 8)).equals(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    )
  )
    return "image/png";
  if (
    bytes.length >= 5 &&
    Buffer.from(bytes.subarray(0, 5)).toString() === "%PDF-"
  )
    return "application/pdf";
  return "application/octet-stream";
}

export function makeRecords(fixture, { schemaVersion } = {}) {
  const rows = [];
  const add = (type, record) => rows.push({ type, id: record.id, record });
  fixture.projects.forEach((row) => add("project", row));
  fixture.contentItems.forEach((row) => add("content_item", row));
  fixture.milestones.forEach((row) => add("milestone", row));
  const quests = [...fixture.quests];
  const questsById = new Map(quests.map((row) => [row.id, row]));
  const questVisiting = new Set();
  const questVisited = new Set();
  const orderedQuests = [];
  const visitQuest = (quest) => {
    if (questVisited.has(quest.id)) return;
    if (questVisiting.has(quest.id))
      throw new Error("synthetic quest parent cycle");
    questVisiting.add(quest.id);
    if (quest.parentQuestId) {
      const parent = questsById.get(quest.parentQuestId);
      if (!parent) throw new Error("synthetic quest parent is missing");
      visitQuest(parent);
    }
    questVisiting.delete(quest.id);
    questVisited.add(quest.id);
    orderedQuests.push(quest);
  };
  quests.sort((a, b) => a.id.localeCompare(b.id)).forEach(visitQuest);
  orderedQuests.forEach((row) => add("quest", row));
  fixture.prerequisites.forEach((row) => add("quest_prerequisite", row));
  fixture.sourceLinks.forEach((row) => add("source_link", row));
  fixture.projectEvents.forEach((row) => add("project_event", row));
  fixture.companions.forEach((row) => add("companion", row));
  fixture.attempts.forEach((row) => add("attempt", row));
  fixture.runEvents.forEach((row) => add("run_event", row));
  fixture.artifacts.forEach((row) => add("artifact", row));
  fixture.attachments.forEach((row) => add("attachment", withoutBytes(row)));
  (fixture.noteRelations ?? []).forEach((row) => add("note_relation", row));
  (fixture.habits ?? []).forEach((row) => add("habit", row));
  (fixture.habitCheckIns ?? []).forEach((row) => add("habit_check_in", row));
  (fixture.questGroups ?? []).forEach((row) => add("quest_group", row));
  (fixture.recurringTasks ?? []).forEach((row) => add("recurring_task", row));
  (fixture.recurringTaskOccurrences ?? []).forEach((row) =>
    add("recurring_task_occurrence", row),
  );
  const hasHabits = Boolean(
    fixture.habits?.length || fixture.habitCheckIns?.length,
  );
  const hasRecurringTasks = Boolean(
    fixture.questGroups?.length || fixture.recurringTasks?.length || fixture.recurringTaskOccurrences?.length,
  );
  const recordOrder =
    schemaVersion === RECURRING_TASK_SCHEMA_VERSION
      ? RECURRING_TASK_RECORD_ORDER
      : schemaVersion === HABIT_SCHEMA_VERSION
      ? HABIT_RECORD_ORDER
      : schemaVersion === SCHEMA_VERSION
        ? NOTE_RELATION_RECORD_ORDER
        : schemaVersion === LEGACY_SCHEMA_VERSION
          ? RECORD_ORDER
          : hasRecurringTasks
            ? RECURRING_TASK_RECORD_ORDER
            : hasHabits
            ? HABIT_RECORD_ORDER
            : fixture.noteRelations?.length
              ? NOTE_RELATION_RECORD_ORDER
              : RECORD_ORDER;
  const rank = new Map(recordOrder.map((type, index) => [type, index]));
  const questOrder = new Map(
    orderedQuests.map((row, index) => [row.id, index]),
  );
  rows.sort((a, b) => {
    const typeOrder = rank.get(a.type) - rank.get(b.type);
    if (typeOrder) return typeOrder;
    if (a.type === "quest" && b.type === "quest")
      return questOrder.get(a.id) - questOrder.get(b.id);
    if (a.type === "project_event") {
      const at = `${a.record.projectId}\0${a.record.createdAt}\0${a.id}`;
      const bt = `${b.record.projectId}\0${b.record.createdAt}\0${b.id}`;
      return at < bt ? -1 : at > bt ? 1 : 0;
    }
    if (a.type === "note_relation") return compareNoteRelationRows(a, b);
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return rows.map(({ type, id, record }) => ({
    type,
    id,
    record,
    recordSha256: sha256(canonicalJson({ type, id, record })),
  }));
}

function occurrenceOrder(value) {
  const match = /^line:(\d+):(\d+)$/.exec(value ?? "");
  return match
    ? [Number(match[1]), Number(match[2])]
    : [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
}

function compareNoteRelationRows(left, right) {
  const source = left.record.sourceItemId.localeCompare(
    right.record.sourceItemId,
  );
  if (source) return source;
  const [leftLine, leftColumn] = occurrenceOrder(left.record.occurrenceLocator);
  const [rightLine, rightColumn] = occurrenceOrder(
    right.record.occurrenceLocator,
  );
  return (
    leftLine - rightLine ||
    leftColumn - rightColumn ||
    left.record.occurrenceLocator.localeCompare(
      right.record.occurrenceLocator,
    ) ||
    left.id.localeCompare(right.id)
  );
}

function withoutBytes(attachment) {
  return Object.fromEntries(
    Object.entries(attachment).filter(([key]) => key !== "bytes"),
  );
}

export function manifestFor(
  fixture,
  rows,
  recordsSha256,
  { schemaVersion } = {},
) {
  const selectedSchemaVersion =
    schemaVersion ??
    (fixture.questGroups?.length || fixture.recurringTasks?.length || fixture.recurringTaskOccurrences?.length
      ? RECURRING_TASK_SCHEMA_VERSION
      : fixture.habits?.length || fixture.habitCheckIns?.length
        ? HABIT_SCHEMA_VERSION
      : fixture.noteRelations?.length
        ? SCHEMA_VERSION
        : LEGACY_SCHEMA_VERSION);
  const recordOrder = recordOrderForSchema(selectedSchemaVersion);
  return {
    format: FORMAT,
    schemaVersion: selectedSchemaVersion,
    owner: "local",
    generatedAt: fixture.generatedAt,
    recordFile: "records.jsonl",
    recordOrder,
    recordCounts: Object.fromEntries(
      recordOrder.map((type) => [
        type,
        rows.filter((row) => row.type === type).length,
      ]),
    ),
    recordsSha256,
    attachments: fixture.attachments.map(withoutBytes),
  };
}

export function safeAttachmentPath(path) {
  if (
    typeof path !== "string" ||
    !path.startsWith("attachments/") ||
    path.includes("\\") ||
    path.includes("\0")
  )
    return false;
  if (path.split("/").some((part) => !part || part === "." || part === ".."))
    return false;
  return /^attachments\/[a-f0-9]{64}$/.test(path);
}

function validateMediaAttachmentRecord(record) {
  const media = record.sourceKey !== undefined;
  if (!media) return false;
  assertExactKeys(record, MEDIA_ATTACHMENT_FIELDS, "media attachment");
  if (
    typeof record.sourceKey !== "string" ||
    !/^[^\x00-\x1f\x7f/\\]{1,200}$/.test(record.sourceKey)
  )
    throw new Error("invalid media attachment source key");
  if (
    typeof record.originalReference !== "string" ||
    !record.originalReference.trim() ||
    record.originalReference.includes("\\") ||
    record.originalReference.includes("\0") ||
    record.originalReference.startsWith("/") ||
    /^[a-z][a-z0-9+.-]*:/i.test(record.originalReference) ||
    record.originalReference.split("/").some((part) => !part || part === "..")
  )
    throw new Error("invalid media attachment original reference");
  if (
    record.sourceMediaType !== null &&
    (typeof record.sourceMediaType !== "string" ||
      record.sourceMediaType.length < 1 ||
      record.sourceMediaType.length > 127)
  )
    throw new Error("invalid media attachment source media type");
  if (
    typeof record.detectedMediaType !== "string" ||
    record.detectedMediaType.length < 1 ||
    record.detectedMediaType.length > 127 ||
    record.detectedMediaType.includes("\0")
  )
    throw new Error("invalid media attachment detected media type");
  if (
    record.checksumSha256 !== record.sha256 ||
    record.byteSize !== record.size ||
    record.mediaType !== record.detectedMediaType ||
    !/^[a-f0-9]{64}$/.test(record.checksumSha256) ||
    !Number.isSafeInteger(record.byteSize) ||
    record.byteSize < 0 ||
    record.byteSize > 512 * 1024 * 1024 ||
    !Number.isInteger(record.position) ||
    record.position < 0 ||
    (record.caption !== null && typeof record.caption !== "string")
  )
    throw new Error("invalid media attachment metadata");
  return true;
}

const HABIT_WEEKDAYS = new Set(["MO", "TU", "WE", "TH", "FR", "SA", "SU"]);
const CIVIL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

function validateHabitRecord(record) {
  assertUuid(record.id, "habit.id");
  assertUuid(record.requestId, "habit.requestId");
  assertString(record.title, "habit.title", { nonEmpty: true });
  if (!Array.isArray(record.weekdays) || record.weekdays.length === 0)
    throw new Error("habit.weekdays must be a non-empty array");
  const weekdays = new Set();
  for (const weekday of record.weekdays) {
    if (typeof weekday !== "string" || !HABIT_WEEKDAYS.has(weekday))
      throw new Error("habit.weekdays contains an unsupported day");
    if (weekdays.has(weekday))
      throw new Error("habit.weekdays contains duplicates");
    weekdays.add(weekday);
  }
  if (
    !new Set([...HABIT_WEEKDAYS].filter((day) => record.weekdays.includes(day)))
      .size
  )
    throw new Error("habit.weekdays must contain a valid day");
  if (!["active", "archived"].includes(record.state))
    throw new Error("habit.state is unsupported");
  if (record.archivedAt !== null)
    assertIso(record.archivedAt, "habit.archivedAt");
  if (record.state === "active" && record.archivedAt !== null)
    throw new Error("active habit cannot have archivedAt");
  if (record.state === "archived" && record.archivedAt === null)
    throw new Error("archived habit must have archivedAt");
  assertIso(record.createdAt, "habit.createdAt");
  assertIso(record.updatedAt, "habit.updatedAt");
  assertPositiveInteger(record.version, "habit.version");
}

function validateHabitCheckInRecord(record) {
  assertUuid(record.id, "habit_check_in.id");
  assertUuid(record.habitId, "habit_check_in.habitId");
  if (
    typeof record.checkInDate !== "string" ||
    !CIVIL_DATE_PATTERN.test(record.checkInDate)
  )
    throw new Error("habit_check_in.checkInDate must be a civil date");
  const candidate = new Date(`${record.checkInDate}T00:00:00Z`);
  if (
    Number.isNaN(candidate.getTime()) ||
    candidate.toISOString().slice(0, 10) !== record.checkInDate
  )
    throw new Error("habit_check_in.checkInDate is invalid");
  if (typeof record.completed !== "boolean")
    throw new Error("habit_check_in.completed must be boolean");
  assertIso(record.createdAt, "habit_check_in.createdAt");
  assertIso(record.updatedAt, "habit_check_in.updatedAt");
  assertPositiveInteger(record.version, "habit_check_in.version");
}

function validateQuestGroupRecord(record) {
  assertUuid(record.id, "quest_group.id");
  assertUuid(record.requestId, "quest_group.requestId");
  if (record.projectId !== null) assertUuid(record.projectId, "quest_group.projectId");
  if (typeof record.title !== "string" || !record.title.trim())
    throw new Error("quest_group.title is invalid");
  if (typeof record.notes !== "string")
    throw new Error("quest_group.notes is invalid");
  if (record.legacyRootTaskId !== null)
    assertUuid(record.legacyRootTaskId, "quest_group.legacyRootTaskId");
  assertIso(record.createdAt, "quest_group.createdAt");
  assertIso(record.updatedAt, "quest_group.updatedAt");
  assertPositiveInteger(record.version, "quest_group.version");
}

function validateRecurringTaskRecord(record) {
  assertUuid(record.id, "recurring_task.id");
  assertUuid(record.requestId, "recurring_task.requestId");
  assertString(record.title, "recurring_task.title", { nonEmpty: true });
  for (const key of ["projectId", "questGroupId", "legacyRecurrenceId", "legacyTemplateId"])
    if (record[key] !== null) assertUuid(record[key], `recurring_task.${key}`);
  if (record.legacyTemplateVersion !== null)
    assertPositiveInteger(record.legacyTemplateVersion, "recurring_task.legacyTemplateVersion");
  assertString(record.timezone, "recurring_task.timezone", { nonEmpty: true });
  if (!CIVIL_DATE_PATTERN.test(record.startDate)) throw new Error("recurring_task.startDate is invalid");
  if (record.endDate !== null && !CIVIL_DATE_PATTERN.test(record.endDate)) throw new Error("recurring_task.endDate is invalid");
  if (!["daily", "weekly", "monthly"].includes(record.frequency)) throw new Error("recurring_task.frequency is unsupported");
  assertPositiveInteger(record.scheduleInterval, "recurring_task.scheduleInterval");
  if (!Array.isArray(record.weekdays)) throw new Error("recurring_task.weekdays must be an array");
  if (record.monthDay !== null && !(record.monthDay === "last" || (Number.isInteger(record.monthDay) && record.monthDay >= 1 && record.monthDay <= 31))) throw new Error("recurring_task.monthDay is invalid");
  if (!Number.isInteger(record.dueOffsetDays)) throw new Error("recurring_task.dueOffsetDays is invalid");
  if (!["waiting_to_schedule", "needs_doing", "archived"].includes(record.state)) throw new Error("recurring_task.state is unsupported");
  if (record.archivedFromState !== null && typeof record.archivedFromState !== "string") throw new Error("recurring_task.archivedFromState is invalid");
  if (record.archivedAt !== null) assertIso(record.archivedAt, "recurring_task.archivedAt");
  if (record.lastSatisfiedOn !== null && !CIVIL_DATE_PATTERN.test(record.lastSatisfiedOn)) throw new Error("recurring_task.lastSatisfiedOn is invalid");
  assertIso(record.createdAt, "recurring_task.createdAt");
  assertIso(record.updatedAt, "recurring_task.updatedAt");
  assertPositiveInteger(record.version, "recurring_task.version");
}

function validateRecurringTaskOccurrenceRecord(record) {
  assertUuid(record.id, "recurring_task_occurrence.id");
  assertUuid(record.recurringTaskId, "recurring_task_occurrence.recurringTaskId");
  assertString(record.occurrenceKey, "recurring_task_occurrence.occurrenceKey", { nonEmpty: true });
  for (const key of ["scheduledOn", "dueOn"])
    if (!CIVIL_DATE_PATTERN.test(record[key])) throw new Error(`recurring_task_occurrence.${key} is invalid`);
  if (!["needs_doing", "complete"].includes(record.state)) throw new Error("recurring_task_occurrence.state is unsupported");
  if (record.completedAt !== null) assertIso(record.completedAt, "recurring_task_occurrence.completedAt");
  if (record.state === "complete" && record.completedAt === null) throw new Error("complete recurring occurrence requires completedAt");
  assertIso(record.createdAt, "recurring_task_occurrence.createdAt");
  assertIso(record.updatedAt, "recurring_task_occurrence.updatedAt");
  assertPositiveInteger(record.version, "recurring_task_occurrence.version");
}

function hasGroupingFields(record) {
  return (
    record &&
    typeof record === "object" &&
    (Object.hasOwn(record, "parentQuestId") ||
      Object.hasOwn(record, "milestoneId"))
  );
}

function validateQuestGroupingRecord(record) {
  if (!hasGroupingFields(record)) return false;
  assertExactKeys(record, GROUPED_QUEST_FIELDS, "grouped quest");
  for (const [key, value] of [
    ["parentQuestId", record.parentQuestId],
    ["milestoneId", record.milestoneId],
  ]) {
    if (
      value !== null &&
      (typeof value !== "string" || !/^[0-9a-f-]{36}$/i.test(value))
    )
      throw new Error(`invalid grouped quest ${key}`);
  }
  if (record.parentQuestId === record.id)
    throw new Error("grouped quest parent cannot be self");
  return true;
}

function validateNoteRelationRecord(record) {
  assertExactKeys(record, NOTE_RELATION_FIELDS, "note relation");
  const uuid = (value) =>
    typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);
  if (!uuid(record.id)) throw new Error("invalid note relation id");
  if (!uuid(record.requestId)) throw new Error("invalid note relation request");
  if (
    typeof record.callerId !== "string" ||
    record.callerId.length < 1 ||
    record.callerId.length > 500
  )
    throw new Error("invalid note relation caller");
  if (
    record.importId !== null &&
    (typeof record.importId !== "string" ||
      record.importId.length < 1 ||
      record.importId.length > 500)
  )
    throw new Error("invalid note relation import");
  if (
    !uuid(record.sourceItemId) ||
    !Number.isSafeInteger(record.sourceVersion) ||
    record.sourceVersion < 1
  )
    throw new Error("invalid note relation source");
  if (!/^[a-f0-9]{64}$/i.test(record.sourceChecksum))
    throw new Error("invalid note relation source checksum");
  if (
    typeof record.occurrenceLocator !== "string" ||
    record.occurrenceLocator.length < 1 ||
    record.occurrenceLocator.length > 500 ||
    typeof record.rawTarget !== "string" ||
    record.rawTarget.length < 1 ||
    record.rawTarget.length > 1000
  )
    throw new Error("invalid note relation raw target");
  if (
    record.rawFragment !== null &&
    (typeof record.rawFragment !== "string" ||
      record.rawFragment.length < 1 ||
      record.rawFragment.length > 1000)
  )
    throw new Error("invalid note relation raw fragment");
  if (
    record.rawLabel !== null &&
    (typeof record.rawLabel !== "string" || record.rawLabel.length > 1000)
  )
    throw new Error("invalid note relation raw label");
  if (!["link", "embed"].includes(record.relationType))
    throw new Error("invalid note relation type");
  if (!["resolved", "ambiguous", "unresolved"].includes(record.targetStatus))
    throw new Error("invalid note relation target status");
  if (
    !["none", "resolved", "ambiguous", "missing"].includes(record.anchorStatus)
  )
    throw new Error("invalid note relation anchor status");
  if (
    !Array.isArray(record.targetCandidateIds) ||
    record.targetCandidateIds.length > 20
  )
    throw new Error("invalid note relation candidates");
  if (
    record.targetCandidateIds.some((id) => !uuid(id)) ||
    new Set(record.targetCandidateIds).size !== record.targetCandidateIds.length
  )
    throw new Error("invalid note relation candidate identity");
  if (
    record.targetStatus === "resolved"
      ? !uuid(record.targetItemId) || record.targetCandidateIds.length > 1
      : record.targetItemId !== null
  )
    throw new Error("invalid note relation target state");
  if (
    record.anchorStatus === "none"
      ? record.rawFragment !== null
      : typeof record.rawFragment !== "string"
  )
    throw new Error("invalid note relation anchor state");
  if (!["active", "retired"].includes(record.relationStatus))
    throw new Error("invalid note relation lifecycle");
  if (
    record.relationStatus === "active"
      ? record.retiredAt !== null
      : typeof record.retiredAt !== "string"
  )
    throw new Error("invalid note relation retirement state");
  if (!Number.isSafeInteger(record.version) || record.version < 1)
    throw new Error("invalid note relation version");
  assertIso(record.retiredAt, "note_relation.retiredAt");
  assertIso(record.createdAt, "note_relation.createdAt");
  assertIso(record.updatedAt, "note_relation.updatedAt");
}

export function isWithin(root, candidate) {
  const normalize = (path) =>
    process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
  const rootPath = normalize(root);
  const candidatePath = normalize(candidate);
  const separator = process.platform === "win32" ? "\\" : "/";
  return (
    candidatePath === rootPath ||
    candidatePath.startsWith(`${rootPath}${separator}`)
  );
}

export async function assertSafeEntry(path, { directory = false } = {}) {
  const entry = await lstat(path);
  if (entry.isSymbolicLink())
    throw new Error(`symlink or junction is not portable: ${path}`);
  if (directory) {
    if (!entry.isDirectory()) throw new Error(`expected a directory: ${path}`);
  } else {
    if (!entry.isFile()) throw new Error(`expected a regular file: ${path}`);
    if (entry.nlink !== 1) throw new Error(`hardlink is not portable: ${path}`);
  }
  return entry;
}

export async function assertSafeAncestors(path) {
  let current = resolve(dirname(path));
  const root = parse(current).root;
  while (true) {
    try {
      const entry = await lstat(current);
      if (entry.isSymbolicLink())
        throw new Error(
          `symlink or junction ancestor is not portable: ${current}`,
        );
      if (!entry.isDirectory())
        throw new Error(`non-directory ancestor: ${current}`);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    if (current === root) return;
    current = dirname(current);
  }
}

export async function assertSafeTree(path) {
  const entry = await lstat(path);
  if (entry.isSymbolicLink())
    throw new Error(`symlink or junction is not portable: ${path}`);
  if (!entry.isDirectory()) {
    if (!entry.isFile()) throw new Error(`unsupported bundle entry: ${path}`);
    if (entry.nlink !== 1) throw new Error(`hardlink is not portable: ${path}`);
    return;
  }
  for (const name of await readdir(path))
    await assertSafeTree(join(path, name));
}

export async function assertConfinedFile(root, path) {
  const rootReal = await realpath(root);
  const fileReal = await realpath(path);
  if (!isWithin(rootReal, fileReal))
    throw new Error(`path escapes bundle: ${path}`);
  await assertSafeEntry(path);
}

export async function assertConfinedDirectory(root, path) {
  const rootReal = await realpath(root);
  const directoryReal = await realpath(path);
  if (!isWithin(rootReal, directoryReal))
    throw new Error(`directory escapes bundle: ${path}`);
  await assertSafeEntry(path, { directory: true });
}

export async function assertConfinedNewFile(root, path) {
  await assertSafeAncestors(path);
  const rootReal = await realpath(root);
  const parentReal = await realpath(dirname(path));
  if (!isWithin(rootReal, parentReal))
    throw new Error(`path escapes bundle: ${path}`);
}

function assertNoForbiddenKeys(value, path = "record") {
  if (Array.isArray(value))
    return value.forEach((entry, index) =>
      assertNoForbiddenKeys(entry, `${path}[${index}]`),
    );
  if (!value || typeof value !== "object") return;
  for (const [key, entry] of Object.entries(value)) {
    if (
      /token|secret|password|(?:api|access|provider)[-_]?key|private.?key|native.?session|machine.?path|execution.?key|credential|authorization/i.test(
        key,
      )
    )
      throw new Error(`${path}.${key} is not portable`);
    assertNoForbiddenKeys(entry, `${path}.${key}`);
  }
}

function validateRecord(record, recordOrder, schemaVersion = SCHEMA_VERSION) {
  if (
    !recordOrder.includes(record.type) ||
    typeof record.id !== "string" ||
    typeof record.recordSha256 !== "string"
  )
    throw new Error("invalid record envelope");
  assertExactKeys(
    record,
    ["type", "id", "record", "recordSha256"],
    `${record.type} envelope`,
  );
  if (
    (record.type !== "attachment" ||
      !validateMediaAttachmentRecord(record.record)) &&
    (record.type !== "quest" || !validateQuestGroupingRecord(record.record)) &&
    record.type !== "note_relation"
  ) {
    const fields =
      record.type === "project" && Object.hasOwn(record.record, "resumeQuestId")
        ? [...RECORD_FIELDS.project, "resumeQuestId"]
        : record.type === "content_item" &&
            schemaVersion === LEGACY_SCHEMA_VERSION &&
            Object.hasOwn(record.record, "userComment")
          ? LEGACY_CONTENT_ITEM_FIELDS
          : RECORD_FIELDS[record.type];
    assertExactKeys(record.record, fields, record.type);
  }
  if (Object.hasOwn(record.record, "id") && record.id !== record.record.id)
    throw new Error(`${record.type} envelope ID does not match record ID`);
  if (
    sha256(
      canonicalJson({
        type: record.type,
        id: record.id,
        record: record.record,
      }),
    ) !== record.recordSha256
  )
    throw new Error(`${record.type}:${record.id} checksum mismatch`);
  assertNoForbiddenKeys(record.record, `${record.type}:${record.id}`);
  validateTimestamps(record.record, `${record.type}:${record.id}`);
  if (record.type === "habit") validateHabitRecord(record.record);
  if (record.type === "habit_check_in")
    validateHabitCheckInRecord(record.record);
  if (record.type === "quest_group") validateQuestGroupRecord(record.record);
  if (record.type === "recurring_task") validateRecurringTaskRecord(record.record);
  if (record.type === "recurring_task_occurrence")
    validateRecurringTaskOccurrenceRecord(record.record);
  if (record.type === "note_relation")
    validateNoteRelationRecord(record.record);
  if (record.type === "attempt") {
    assertAllowedKeys(record.record.scope, SCOPE_FIELDS, "attempt.scope");
    if (!Array.isArray(record.record.scope.items))
      throw new Error("attempt.scope.items must be an array");
    record.record.scope.items.forEach((item) =>
      assertExactKeys(item, SCOPE_ITEM_FIELDS, "attempt.scope.items[]"),
    );
    if (
      record.record.scope.unresolvedSources !== undefined &&
      !Array.isArray(record.record.scope.unresolvedSources)
    )
      throw new Error("attempt.scope.unresolvedSources must be an array");
    (record.record.scope.unresolvedSources ?? []).forEach((source) =>
      assertExactKeys(
        source,
        ["id", "version", "reason"],
        "attempt.scope.unresolvedSources[]",
      ),
    );
    record.record.reviewDecisions.forEach((decision) =>
      assertExactKeys(decision, REVIEW_FIELDS, "attempt.reviewDecisions[]"),
    );
    if (record.record.scope.sourcePreview !== undefined)
      assertExactKeys(
        record.record.scope.sourcePreview,
        ["finalUrl", "title", "excerpt", "contentSha256"],
        "attempt.scope.sourcePreview",
      );
    for (const key of ["sourcePreviewIds", "sourcePreviewChecksums"]) {
      if (
        record.record.scope[key] !== undefined &&
        !Array.isArray(record.record.scope[key])
      )
        throw new Error(`attempt.scope.${key} must be an array`);
    }
    if (record.record.scope.sourcePreviewChecksums)
      for (const checksum of record.record.scope.sourcePreviewChecksums)
        if (!/^[a-f0-9]{64}$/.test(checksum))
          throw new Error("invalid source preview checksum");
  }
  if (record.type === "project_event") {
    validateProjectEventPayload(record.record.eventType, record.record.payload);
  }
  if (record.type === "run_event") {
    validateRunEventPayload(record.record.type, record.record.payload);
    if (!Number.isInteger(record.record.sequence) || record.record.sequence < 1)
      throw new Error("run event sequence must be a positive integer");
  }
  if (
    record.type === "source_link" &&
    !["project", "quest"].includes(record.record.targetType)
  )
    throw new Error("source link target type is unsupported");
  if (record.type === "artifact") {
    if (sha256(record.record.body) !== record.record.bodySha256)
      throw new Error("artifact body checksum mismatch");
    assertExactKeys(
      record.record.provenance,
      ["sources", "citations", "unknownMarkers"],
      "artifact.provenance",
    );
    record.record.provenance.sources.forEach((source) => {
      assertExactKeys(source, SOURCE_FIELDS, "artifact.provenance.sources[]");
      if (sha256(source.body) !== source.checksum)
        throw new Error("cited source checksum mismatch");
    });
    record.record.provenance.citations.forEach((citation) =>
      assertExactKeys(
        citation,
        CITATION_FIELDS,
        "artifact.provenance.citations[]",
      ),
    );
    if (
      !record.record.provenance.unknownMarkers.every(
        (marker) => typeof marker === "string",
      )
    )
      throw new Error("artifact provenance unknownMarkers must be strings");
  }
  if (record.type === "attachment") {
    if (!validateMediaAttachmentRecord(record.record))
      assertExactKeys(record.record, RECORD_FIELDS.attachment, "attachment");
    record.record.sourceRefs.forEach((ref) =>
      assertExactKeys(ref, ATTACHMENT_REF_FIELDS, "attachment.sourceRefs[]"),
    );
    if (
      record.record.sourceRefs.some(
        (ref) => !["content_item", "artifact"].includes(ref.type),
      )
    )
      throw new Error("attachment source type is unsupported");
  }
}

function validateCompletionTrailReferences(eventRow, trail, byType, recordIds) {
  const event = eventRow.record;
  if (trail.completionEventId !== eventRow.id)
    throw new Error("completion trail event identity is broken");
  if (trail.milestoneId !== event.payload.milestoneId)
    throw new Error("completion trail milestone identity is broken");
  if (trail.project.id !== event.projectId)
    throw new Error("completion trail project identity is broken");
  const project = byType.get(`project:${event.projectId}`);
  if (!project) throw new Error("completion trail project reference is broken");
  const milestone = byType.get(`milestone:${trail.milestoneId}`);
  if (!milestone || milestone.record.projectId !== event.projectId)
    throw new Error("completion trail milestone reference is broken");
  for (const quest of trail.quests) {
    if (!byType.has(`quest:${quest.id}`) && recordIds.has(quest.id))
      throw new Error("completion trail quest reference has wrong type");
    if (
      quest.membership.projectId !== trail.project.id ||
      quest.membership.milestoneId !== trail.milestoneId
    )
      throw new Error("completion trail historical membership is broken");
    const decisions = [];
    for (const decision of quest.decisions) {
      const eventRef = byType.get(`run_event:${decision.eventId}`);
      if (!eventRef && recordIds.has(decision.eventId))
        throw new Error("completion trail decision reference has wrong type");
      const run = byType.get(`attempt:${decision.runId}`);
      if (!run && recordIds.has(decision.runId))
        throw new Error("completion trail run reference has wrong type");
      if (run && run.record.questId !== quest.id)
        throw new Error("completion trail run reference is broken");
      if (
        eventRef &&
        (eventRef.record.runId !== decision.runId ||
          eventRef.record.type !== decision.type ||
          !matchesTrailTimestamp(decision.at, eventRef.record.createdAt))
      )
        throw new Error("completion trail decision identity is broken");
      if (
        eventRef &&
        Object.hasOwn(decision, "requestId") !==
          (eventRef.record.requestId !== null)
      )
        throw new Error("completion trail decision request presence is broken");
      if (
        eventRef &&
        eventRef.record.requestId !== (decision.requestId ?? null)
      )
        throw new Error("completion trail decision request is broken");
      decisions.push({
        at: decision.at,
        sequence: eventRef?.record.sequence ?? null,
        eventId: decision.eventId,
      });
    }
    for (let index = 1; index < decisions.length; index += 1) {
      const previous = decisions[index - 1];
      const current = decisions[index];
      if (
        previous.at > current.at ||
        (previous.at === current.at &&
          previous.sequence !== null &&
          current.sequence !== null &&
          (previous.sequence > current.sequence ||
            (previous.sequence === current.sequence &&
              previous.eventId > current.eventId)))
      )
        throw new Error("completion trail decisions are out of order");
    }
    if (Object.hasOwn(quest, "completionEventId")) {
      const completion = byType.get(`project_event:${quest.completionEventId}`);
      if (!completion && recordIds.has(quest.completionEventId))
        throw new Error(
          "completion trail quest event reference has wrong type",
        );
      if (
        completion &&
        (![
          "simulation_accepted",
          "run_accepted",
          "quest_updated",
          "quest_moved_in",
        ].includes(completion.record.eventType) ||
          completion.record.projectId !== trail.project.id)
      )
        throw new Error("completion trail quest event scope is broken");
      const payload = completion?.record.payload;
      if (completion && payload.questId !== quest.id)
        throw new Error("completion trail quest event identity is broken");
      if (
        completion &&
        ["quest_updated", "quest_moved_in"].includes(
          completion.record.eventType,
        ) &&
        payload.status.to !== "done"
      )
        throw new Error(
          "completion trail quest event does not prove completion",
        );
    }
    if (Object.hasOwn(quest, "acceptedArtifact")) {
      const artifactRun = byType.get(`attempt:${quest.acceptedArtifact.runId}`);
      if (!artifactRun && recordIds.has(quest.acceptedArtifact.runId))
        throw new Error("completion trail artifact run has wrong type");
      if (
        artifactRun &&
        (artifactRun.record.questId !== quest.id ||
          artifactRun.record.reviewState !== "accepted")
      )
        throw new Error("completion trail artifact run scope is broken");
      const artifact = [...byType.values()].find(
        (row) =>
          row.type === "artifact" &&
          row.record.runId === quest.acceptedArtifact.runId,
      );
      if (
        artifact &&
        (artifact.record.bodySha256 !== quest.acceptedArtifact.checksum ||
          !matchesTrailTimestamp(
            quest.acceptedArtifact.createdAt,
            artifact.record.createdAt,
          ))
      )
        throw new Error("completion trail artifact identity is broken");
    }
    if (quest.provenance?.status === "recorded") {
      for (const sourceId of quest.provenance.sourceIds)
        if (!byType.has(`content_item:${sourceId}`) && recordIds.has(sourceId))
          throw new Error(
            "completion trail provenance reference has wrong type",
          );
    }
  }
}

function validateReferences(rows) {
  const byType = new Map();
  const recordIds = new Set();
  const unresolvedSourceIds = new Set();
  rows.forEach((row) => {
    const key = `${row.type}:${row.id}`;
    if (byType.has(key)) throw new Error(`duplicate canonical record ${key}`);
    byType.set(key, row);
    recordIds.add(row.id);
    if (row.type === "attempt")
      for (const source of row.record.scope.unresolvedSources ?? [])
        unresolvedSourceIds.add(source.id);
  });
  const has = (type, id) => id === null || byType.has(`${type}:${id}`);
  const runEventSequences = new Set();
  const mediaSourceKeys = new Set();
  const mediaPositions = new Set();
  const habitCheckInDates = new Set();
  const recurringOpenTasks = new Set();
  const questRows = rows.filter((row) => row.type === "quest");
  const groupedQuestRows = questRows.filter((row) =>
    hasGroupingFields(row.record),
  );
  if (groupedQuestRows.length && groupedQuestRows.length !== questRows.length)
    throw new Error("quest grouping fields must be present on every quest");
  const questRowIndexes = new Map(
    questRows.map((row, index) => [`${row.id}`, index]),
  );
  const questVisitState = new Map();
  const visitGroupedQuest = (row) => {
    const state = questVisitState.get(row.id);
    if (state === "visiting") throw new Error("quest parent cycle");
    if (state === "visited") return;
    questVisitState.set(row.id, "visiting");
    if (row.record.parentQuestId !== null) {
      const parent = byType.get(`quest:${row.record.parentQuestId}`);
      if (!parent) throw new Error("quest parent reference is broken");
      if (parent.record.projectId !== row.record.projectId)
        throw new Error("quest parent must stay in the same project");
      visitGroupedQuest(parent);
      if (questRowIndexes.get(parent.id) > questRowIndexes.get(row.id))
        throw new Error("quest parent must precede child");
    }
    if (row.record.milestoneId !== null) {
      const milestone = byType.get(`milestone:${row.record.milestoneId}`);
      if (!milestone) throw new Error("quest milestone reference is broken");
      if (milestone.record.projectId !== row.record.projectId)
        throw new Error("quest milestone must stay in the same project");
    }
    questVisitState.set(row.id, "visited");
  };
  groupedQuestRows.forEach(visitGroupedQuest);
  for (const row of rows.filter((entry) => entry.type === "attempt")) {
    const seen = new Set();
    let current = row;
    while (current.record.previousRunId !== null) {
      if (typeof current.record.previousRunId !== "string")
        throw new Error("attempt previousRunId must be a string or null");
      if (seen.has(current.id))
        throw new Error("attempt previousRunId chain is cyclic");
      seen.add(current.id);
      const previous = byType.get(`attempt:${current.record.previousRunId}`);
      if (!previous || previous.record.runKind !== current.record.runKind)
        throw new Error("attempt previousRunId predecessor is invalid");
      if (
        previous.record.questId !== current.record.questId ||
        previous.record.contentItemId !== current.record.contentItemId
      )
        throw new Error("attempt previousRunId target is not preserved");
      current = previous;
    }
    if (seen.has(current.id))
      throw new Error("attempt previousRunId chain is cyclic");
  }
  for (const row of rows.filter((entry) => entry.type === "attempt")) {
    for (const decision of row.record.reviewDecisions) {
      if (decision.resultRunId === null) continue;
      const revision = byType.get(`attempt:${decision.resultRunId}`);
      if (
        !revision ||
        revision.record.previousRunId !== row.id ||
        revision.record.runKind !== row.record.runKind ||
        revision.record.questId !== row.record.questId ||
        revision.record.contentItemId !== row.record.contentItemId
      )
        throw new Error("review decision resultRunId is not a linked revision");
    }
  }
  for (const row of rows) {
    const record = row.record;
    if (row.type === "project" && Object.hasOwn(record, "resumeQuestId")) {
      assertUuid(record.resumeQuestId, "project.resumeQuestId");
      if (
        byType.get(`quest:${record.resumeQuestId}`)?.record.projectId !== row.id
      )
        throw new Error("saved quest must be included in the selected project");
    }
    if (row.type === "milestone" && !has("project", record.projectId))
      throw new Error("milestone project reference is broken");
    if (
      row.type === "quest_prerequisite" &&
      (!has("project", record.projectId) ||
        !has("quest", record.questId) ||
        !has("quest", record.prerequisiteQuestId) ||
        record.questId === record.prerequisiteQuestId ||
        byType.get(`quest:${record.questId}`)?.record.projectId !==
          record.projectId ||
        byType.get(`quest:${record.prerequisiteQuestId}`)?.record.projectId !==
          record.projectId)
    )
      throw new Error("quest prerequisite reference is broken");
    if (
      row.type === "quest" &&
      (!has("project", record.projectId) ||
        !has("content_item", record.sourceItemId))
    )
      throw new Error("quest reference is broken");
    if (
      row.type === "note_relation" &&
      (!has("content_item", record.sourceItemId) ||
        (record.targetItemId !== null &&
          !has("content_item", record.targetItemId)) ||
        record.targetCandidateIds.some(
          (candidateId) => !has("content_item", candidateId),
        ))
    )
      throw new Error("note relation reference is broken");
    if (row.type === "habit_check_in" && !has("habit", record.habitId))
      throw new Error("habit check-in reference is broken");
    if (row.type === "quest_group" && !has("project", record.projectId))
      throw new Error("quest group project reference is broken");
    if (
      row.type === "recurring_task" &&
      (!has("project", record.projectId) || !has("quest_group", record.questGroupId))
    )
      throw new Error("recurring task parent reference is broken");
    if (row.type === "recurring_task_occurrence") {
      if (!has("recurring_task", record.recurringTaskId))
        throw new Error("recurring task occurrence reference is broken");
      if (record.state === "needs_doing") {
        if (recurringOpenTasks.has(record.recurringTaskId))
          throw new Error("recurring task has multiple open occurrences");
        recurringOpenTasks.add(record.recurringTaskId);
      }
    }
    if (row.type === "habit_check_in") {
      const dateKey = `${record.habitId}\0${record.checkInDate}`;
      if (habitCheckInDates.has(dateKey))
        throw new Error("duplicate habit check-in date");
      habitCheckInDates.add(dateKey);
    }
    if (
      row.type === "source_link" &&
      (!has(
        record.targetType === "project" ? "project" : "quest",
        record.targetId,
      ) ||
        !has("content_item", record.itemId))
    )
      throw new Error("source link reference is broken");
    if (row.type === "project_event") {
      if (!has("project", record.projectId))
        throw new Error("event project reference is broken");
      if (
        record.eventType === "milestone_updated" &&
        Object.hasOwn(record.payload, "completionTrail")
      )
        validateCompletionTrailReferences(
          row,
          record.payload.completionTrail,
          byType,
          recordIds,
        );
    }
    if (
      row.type === "attempt" &&
      (!has("companion", record.agentId) ||
        !has("quest", record.questId) ||
        !has("attempt", record.previousRunId))
    )
      throw new Error("attempt reference is broken");
    if (row.type === "artifact" && !has("attempt", record.runId))
      throw new Error("artifact attempt reference is broken");
    if (row.type === "run_event") {
      if (!has("attempt", record.runId))
        throw new Error("run event attempt reference is broken");
      const attempt = byType.get(`attempt:${record.runId}`);
      if (["changes_requested", "retry_requested"].includes(record.type)) {
        const successor = byType.get(`attempt:${record.payload.resultRunId}`);
        if (
          !attempt ||
          !successor ||
          successor.record.previousRunId !== record.runId ||
          successor.record.runKind !== attempt.record.runKind ||
          successor.record.questId !== attempt.record.questId ||
          successor.record.contentItemId !== attempt.record.contentItemId
        )
          throw new Error(
            record.type === "changes_requested"
              ? "run event revision reference is broken"
              : "run event retry reference is broken",
          );
      }
      if (
        record.type === "accepted" &&
        attempt?.record.reviewState !== "accepted"
      )
        throw new Error("accepted run event does not match review state");
      const sequenceKey = `${record.runId}:${record.sequence}`;
      if (runEventSequences.has(sequenceKey))
        throw new Error("duplicate run event sequence");
      runEventSequences.add(sequenceKey);
    }
    if (row.type === "attachment") {
      for (const ref of record.sourceRefs)
        if (!has(ref.type, ref.id))
          throw new Error("attachment source reference is broken");
      if (record.sourceKey !== undefined) {
        const contentRefs = record.sourceRefs.filter(
          (ref) => ref.type === "content_item",
        );
        if (!contentRefs.length)
          throw new Error(
            "media attachment requires a content source reference",
          );
        for (const ref of contentRefs) {
          const key = `${ref.id}\0${record.sourceKey}`;
          const position = `${ref.id}\0${record.position}`;
          if (mediaSourceKeys.has(key))
            throw new Error("duplicate media attachment source key");
          if (mediaPositions.has(position))
            throw new Error("duplicate media attachment position");
          mediaSourceKeys.add(key);
          mediaPositions.add(position);
        }
      }
    }
    if (row.type === "artifact") {
      for (const source of record.provenance.sources)
        if (
          !has("content_item", source.id) &&
          !unresolvedSourceIds.has(source.id)
        )
          throw new Error("cited source reference is broken");
      for (const citation of record.provenance.citations) {
        if (
          !Number.isInteger(citation.sourceIndex) ||
          citation.sourceIndex < 1 ||
          citation.sourceIndex > record.provenance.sources.length
        )
          throw new Error("citation source index is broken");
        const source = record.provenance.sources[citation.sourceIndex - 1];
        if (
          citation.sourceId !== source.id ||
          citation.sourceVersion !== source.version ||
          citation.sourceChecksum !== source.checksum
        )
          throw new Error("citation source identity is broken");
        if (
          !Number.isInteger(citation.offset) ||
          citation.offset < 0 ||
          record.body.slice(
            citation.offset,
            citation.offset + citation.marker.length,
          ) !== citation.marker
        )
          throw new Error("citation marker offset is broken");
      }
    }
  }
  return byType;
}

function validateOrder(rows, recordOrder) {
  const rank = new Map(recordOrder.map((type, index) => [type, index]));
  let previous = -1;
  for (const row of rows) {
    const current = rank.get(row.type);
    if (current < previous)
      throw new Error("records are not in dependency order");
    previous = current;
  }
  for (let index = 1; index < rows.length; index += 1) {
    const left = rows[index - 1];
    const right = rows[index];
    if (left.type === "project_event" && right.type === "project_event") {
      const leftKey = `${left.record.projectId}\0${left.record.createdAt}\0${left.id}`;
      const rightKey = `${right.record.projectId}\0${right.record.createdAt}\0${right.id}`;
      if (leftKey > rightKey)
        throw new Error("project events are out of order");
    }
    if (left.type === "note_relation" && right.type === "note_relation") {
      if (compareNoteRelationRows(left, right) > 0)
        throw new Error("note relations are out of authored-occurrence order");
    }
  }
}

/** Validate canonical rows without reading or writing a bundle directory. */
export function validateCanonicalRows(rows, manifest) {
  if (!Array.isArray(rows) || !manifest || typeof manifest !== "object")
    throw new Error("canonical rows and manifest are required");
  const recordOrder = recordOrderForSchema(manifest.schemaVersion);
  if (manifest.format !== FORMAT || manifest.owner !== "local")
    throw new Error("unsupported manifest contract");
  if (canonicalJson(manifest.recordOrder) !== canonicalJson(recordOrder))
    throw new Error("unsupported record order");
  rows.forEach((row) =>
    validateRecord(row, recordOrder, manifest.schemaVersion),
  );
  validateOrder(rows, recordOrder);
  const byType = validateReferences(rows);
  const counts = Object.fromEntries(
    recordOrder.map((type) => [
      type,
      rows.filter((row) => row.type === type).length,
    ]),
  );
  if (canonicalJson(counts) !== canonicalJson(manifest.recordCounts))
    throw new Error("record counts mismatch");
  return { byType, counts };
}

export async function exportSyntheticFixture(
  outputDirectory,
  {
    generatedAt,
    media = false,
    grouping = false,
    noteRelations = false,
    completionTrail = false,
    regroup = false,
  } = {},
) {
  const output = resolve(outputDirectory);
  await assertSafeAncestors(output);
  await mkdir(output, { recursive: true });
  await assertSafeEntry(output, { directory: true });
  await assertSafeTree(output);
  for (const name of ["manifest.json", "records.jsonl"]) {
    try {
      await lstat(join(output, name));
      throw new Error(`refusing to overwrite ${join(output, name)}`);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  const fixture = completionTrail
    ? createSyntheticCompletionTrailFixture({
        regroup,
        grouping,
        media,
        noteRelations,
      })
    : noteRelations
      ? createSyntheticNoteRelationFixture({ grouping, media })
      : grouping
        ? media
          ? createSyntheticGroupingMediaFixture()
          : createSyntheticGroupingFixture()
        : media
          ? createSyntheticMediaFixture()
          : createSyntheticFixture();
  if (generatedAt) fixture.generatedAt = generatedAt;
  const rows = makeRecords(fixture);
  const recordsBytes = Buffer.from(
    rows.map((row) => canonicalJson(row)).join("\n") + "\n",
    "utf8",
  );
  const recordsPath = join(output, "records.jsonl");
  await assertConfinedNewFile(output, recordsPath);
  await writeFile(recordsPath, recordsBytes, { flag: "wx" });
  const attachmentsDirectory = join(output, "attachments");
  await mkdir(attachmentsDirectory, { recursive: true });
  await assertConfinedDirectory(output, attachmentsDirectory);
  const writtenAttachmentPaths = new Set();
  for (const attachment of fixture.attachments) {
    if (!safeAttachmentPath(attachment.path))
      throw new Error("synthetic attachment path is unsafe");
    const attachmentPath = join(output, attachment.path);
    if (!isWithin(output, attachmentPath))
      throw new Error("synthetic attachment escapes output");
    await assertConfinedNewFile(output, attachmentPath);
    if (!writtenAttachmentPaths.has(attachment.path)) {
      await writeFile(attachmentPath, attachment.bytes, { flag: "wx" });
      writtenAttachmentPaths.add(attachment.path);
    }
  }
  const manifest = manifestFor(fixture, rows, sha256(recordsBytes));
  const manifestPath = join(output, "manifest.json");
  await assertConfinedNewFile(output, manifestPath);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
  });
  return validateBundle(output);
}

export async function exportSyntheticCompletionTrailFixture(
  outputDirectory,
  {
    generatedAt,
    regroup = false,
    grouping = false,
    media = false,
    noteRelations = false,
  } = {},
) {
  return exportSyntheticFixture(outputDirectory, {
    generatedAt,
    completionTrail: true,
    regroup,
    grouping,
    media,
    noteRelations,
  });
}

export async function exportSyntheticMediaFixture(
  outputDirectory,
  options = {},
) {
  return exportSyntheticFixture(outputDirectory, { ...options, media: true });
}

export async function exportSyntheticGroupingFixture(
  outputDirectory,
  options = {},
) {
  return exportSyntheticFixture(outputDirectory, {
    ...options,
    grouping: true,
  });
}

export async function exportSyntheticGroupingMediaFixture(
  outputDirectory,
  options = {},
) {
  return exportSyntheticFixture(outputDirectory, {
    ...options,
    grouping: true,
    media: true,
  });
}

export async function exportSyntheticNoteRelationFixture(
  outputDirectory,
  options = {},
) {
  return exportSyntheticFixture(outputDirectory, {
    ...options,
    grouping: true,
    media: true,
    noteRelations: true,
  });
}

export async function validateBundle(
  bundleDirectory,
  { includeRecords = false } = {},
) {
  const bundle = resolve(bundleDirectory);
  await assertSafeAncestors(bundle);
  await assertSafeEntry(bundle, { directory: true });
  await assertSafeTree(bundle);
  const rootEntries = await readdir(bundle);
  if (
    rootEntries.some(
      (name) =>
        !["manifest.json", "records.jsonl", "attachments"].includes(name),
    ) ||
    rootEntries.length !== 3
  )
    throw new Error("bundle contains an unlisted root entry");
  const manifestPath = join(bundle, "manifest.json");
  await assertConfinedFile(bundle, manifestPath);
  const manifestBytes = await readFile(manifestPath);
  if (
    manifestBytes[0] === 0xef &&
    manifestBytes[1] === 0xbb &&
    manifestBytes[2] === 0xbf
  )
    throw new Error("manifest must not contain a BOM");
  if (manifestBytes.includes(0x0d))
    throw new Error("manifest must use LF line endings");
  const manifestText = new TextDecoder("utf-8", { fatal: true }).decode(
    manifestBytes,
  );
  scanJson(manifestText.trimEnd());
  const manifest = JSON.parse(manifestText);
  assertExactKeys(
    manifest,
    [
      "format",
      "schemaVersion",
      "owner",
      "generatedAt",
      "recordFile",
      "recordOrder",
      "recordCounts",
      "recordsSha256",
      "attachments",
    ],
    "manifest",
  );
  if (
    manifest.format !== FORMAT ||
    ![
      LEGACY_SCHEMA_VERSION,
      SCHEMA_VERSION,
      HABIT_SCHEMA_VERSION,
      RECURRING_TASK_SCHEMA_VERSION,
    ].includes(
      manifest.schemaVersion,
    ) ||
    manifest.owner !== "local"
  )
    throw new Error("unsupported manifest contract");
  const recordOrder = recordOrderForSchema(manifest.schemaVersion);
  assertIso(manifest.generatedAt, "manifest.generatedAt");
  if (manifest.recordFile !== "records.jsonl")
    throw new Error("manifest.recordFile must be records.jsonl");
  if (canonicalJson(manifest.recordOrder) !== canonicalJson(recordOrder))
    throw new Error("unsupported record order");
  const recordsPath = join(bundle, manifest.recordFile);
  await assertConfinedFile(bundle, recordsPath);
  const recordsBytes = await readFile(recordsPath);
  if (sha256(recordsBytes) !== manifest.recordsSha256)
    throw new Error("records file checksum mismatch");
  if (
    recordsBytes[0] === 0xef &&
    recordsBytes[1] === 0xbb &&
    recordsBytes[2] === 0xbf
  )
    throw new Error("records must not contain a BOM");
  if (recordsBytes.includes(0x0d))
    throw new Error("records must use exact LF line endings");
  const recordsText = new TextDecoder("utf-8", { fatal: true }).decode(
    recordsBytes,
  );
  if (!recordsText.endsWith("\n")) throw new Error("records must end with LF");
  const lines = recordsText.slice(0, -1).split("\n");
  if (lines.some((line) => line.length === 0))
    throw new Error("records must not contain blank lines");
  const rows = lines.map(parseCanonicalLine);
  const { byType, counts } = validateCanonicalRows(rows, manifest);
  const attachmentRows = rows.filter((row) => row.type === "attachment");
  if (manifest.attachments.length !== attachmentRows.length)
    throw new Error("attachment manifest mismatch");
  const attachmentPaths = new Set();
  const attachmentsDirectory = join(bundle, "attachments");
  await assertConfinedDirectory(bundle, attachmentsDirectory);
  for (const attachment of manifest.attachments) {
    if (!validateMediaAttachmentRecord(attachment))
      assertExactKeys(
        attachment,
        RECORD_FIELDS.attachment,
        "manifest attachment",
      );
    if (
      !safeAttachmentPath(attachment.path) ||
      attachment.path !== `attachments/${attachment.sha256}`
    )
      throw new Error("unsafe attachment path");
    attachmentPaths.add(attachment.path);
    const attachmentPath = join(bundle, attachment.path);
    if (!isWithin(bundle, attachmentPath))
      throw new Error("attachment escapes bundle");
    await assertConfinedFile(bundle, attachmentPath);
    let digest;
    try {
      digest = await streamFileDigest(attachmentPath, {
        expectedSha256: attachment.sha256,
        expectedSize: attachment.size,
        prefixBytes: 12,
        label: "attachment",
      });
    } catch {
      throw new Error("attachment bytes checksum mismatch");
    }
    if (
      attachment.sourceKey !== undefined &&
      detectFixtureMediaType(digest.prefix) !== attachment.detectedMediaType
    )
      throw new Error("attachment detected media type mismatch");
    const row = byType.get(`attachment:${attachment.id}`);
    if (!row || canonicalJson(row.record) !== canonicalJson(attachment))
      throw new Error("attachment metadata mismatch");
  }
  for (const row of attachmentRows) {
    const target = resolve(bundle, row.record.path);
    const rel = relative(bundle, target);
    if (rel.startsWith("..") || resolve(bundle, rel) !== target)
      throw new Error("attachment escapes bundle");
  }
  const files = await readdir(join(bundle, "attachments"));
  if (files.some((name) => !attachmentPaths.has(`attachments/${name}`)))
    throw new Error("unlisted attachment file");
  return {
    format: manifest.format,
    schemaVersion: manifest.schemaVersion,
    counts,
    recordsSha256: manifest.recordsSha256,
    ...(includeRecords ? { manifest, rows, bundle } : {}),
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  if (args.includes("--recurrence")) {
    import("./m13-recurrence-portable.mjs")
      .then(async ({ runRecurrenceExportCli }) => {
        console.log(JSON.stringify(await runRecurrenceExportCli(args)));
      })
      .catch((error) => {
        const code =
          error?.name === "RecurrenceProfileError"
            ? "unsupported_recurrence_state"
            : error?.code;
        console.error(
          JSON.stringify({
            error:
              typeof code === "string" && /^[a-z][a-z0-9_]{1,63}$/.test(code)
                ? code
                : "recurrence_export_failed",
          }),
        );
        process.exitCode = 1;
      });
  } else if (args.includes("--people")) {
    import("./m25-people-profile-restore.mjs")
      .then(async ({ runPeopleProfileExportCli }) => {
        try {
          console.log(JSON.stringify(await runPeopleProfileExportCli(args)));
        } catch (error) {
          console.error(
            JSON.stringify({
              error:
                typeof error?.code === "string"
                  ? error.code
                  : "people_export_failed",
            }),
          );
          process.exitCode = 1;
        }
      })
      .catch(() => {
        console.error(JSON.stringify({ error: "people_export_failed" }));
        process.exitCode = 1;
      });
  } else if (args.includes("--selection")) {
    import("./m20-selection.mjs")
      .then(async ({ runSelectedExportCli }) => {
        try {
          console.log(JSON.stringify(await runSelectedExportCli(args)));
        } catch (error) {
          console.error(
            JSON.stringify({
              error:
                typeof error?.code === "string"
                  ? error.code
                  : "selected_export_failed",
            }),
          );
          process.exitCode = 1;
        }
      })
      .catch(() => {
        console.error(JSON.stringify({ error: "selected_export_failed" }));
        process.exitCode = 1;
      });
  } else if (args.includes("--project")) {
    import("./m20-project-export-publish.mjs")
      .then(async ({ runProjectExportCli, projectExportFailureCode }) => {
        try {
          const result = await runProjectExportCli(args);
          console.log(JSON.stringify(result));
        } catch (error) {
          console.error(
            JSON.stringify({ error: projectExportFailureCode(error) }),
          );
          process.exitCode = 1;
        }
      })
      .catch(() => {
        console.error(JSON.stringify({ error: "project_export_failed" }));
        process.exitCode = 1;
      });
  } else {
    const fixture = args.includes("--fixture");
    const media = args.includes("--media");
    const outIndex = args.indexOf("--out");
    const output = outIndex >= 0 ? args[outIndex + 1] : undefined;
    if (!fixture || !output) {
      console.error(
        "Usage: node scripts/m20-export.mjs --fixture --out <bundle-directory>",
      );
      process.exitCode = 2;
    } else {
      exportSyntheticFixture(output, { media })
        .then((result) => console.log(JSON.stringify(result)))
        .catch((error) => {
          console.error(error instanceof Error ? error.message : error);
          process.exitCode = 1;
        });
    }
  }
}
