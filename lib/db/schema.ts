import {
  pgTable,
  text,
  timestamp,
  uuid,
  integer,
  bigint,
  index,
  jsonb,
  boolean,
  primaryKey,
  date as pgDate,
  unique,
  uniqueIndex,
  foreignKey,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const contentItems = pgTable(
  "content_items",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull().unique(),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    originalUrl: text("original_url"),
    originalBody: text("original_body"),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    status: text("status").notNull().default("active"),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: integer("version").notNull().default(1),
  },
  (table) => ({
    ownerIdUnique: unique("content_items_owner_id_unique").on(
      table.ownerKey,
      table.id,
    ),
    statusUpdatedIdx: index("content_items_status_updated_idx").on(
      table.status,
      table.updatedAt.desc(),
    ),
  }),
);

export type ContentItem = typeof contentItems.$inferSelect;

export const habits = pgTable(
  "habits",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull(),
    title: text("title").notNull(),
    weekdays: text("weekdays")
      .array()
      .notNull()
      .default(sql`ARRAY['SU','MO','TU','WE','TH','FR','SA']::text[]`),
    state: text("state").notNull().default("active"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    ownerIdUnique: unique("habits_owner_id_uq").on(table.ownerKey, table.id),
    ownerRequestUnique: unique("habits_owner_request_id_uq").on(
      table.ownerKey,
      table.requestId,
    ),
    ownerStateCreatedIdx: index("habits_owner_state_created_idx").on(
      table.ownerKey,
      table.state,
      table.createdAt,
      table.id,
    ),
    weekdaysValid: check(
      "habits_weekdays_ck",
      sql`cardinality(${table.weekdays}) BETWEEN 1 AND 7 AND momentum_recurrence_weekdays_valid(${table.weekdays})`,
    ),
    archiveStateValid: check(
      "habits_archive_state_ck",
      sql`(${table.state} = 'active' AND ${table.archivedAt} IS NULL) OR (${table.state} = 'archived' AND ${table.archivedAt} IS NOT NULL)`,
    ),
  }),
);

export type Habit = typeof habits.$inferSelect;

export const habitCheckIns = pgTable(
  "habit_check_ins",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    habitId: uuid("habit_id").notNull(),
    checkInDate: pgDate("check_in_date", { mode: "string" }).notNull(),
    completed: boolean("completed").notNull().default(true),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    ownerIdUnique: unique("habit_check_ins_owner_id_uq").on(
      table.ownerKey,
      table.id,
    ),
    ownerHabitDateUnique: unique("habit_check_ins_owner_habit_date_uq").on(
      table.ownerKey,
      table.habitId,
      table.checkInDate,
    ),
    ownerHabitFk: foreignKey({
      name: "habit_check_ins_owner_habit_fk",
      columns: [table.ownerKey, table.habitId],
      foreignColumns: [habits.ownerKey, habits.id],
    }),
    ownerDateIdx: index("habit_check_ins_owner_date_idx").on(
      table.ownerKey,
      table.checkInDate,
      table.habitId,
    ),
  }),
);

export type HabitCheckIn = typeof habitCheckIns.$inferSelect;

export const people = pgTable(
  "people",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull().unique(),
    displayName: text("display_name").notNull(),
    normalizedDisplayName: text("normalized_display_name").notNull(),
    organization: text("organization"),
    contactChannels: jsonb("contact_channels")
      .$type<PersonContactChannel[]>()
      .notNull()
      .default([]),
    notes: text("notes").notNull().default(""),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    ownerIdUnique: unique("people_owner_id_uq").on(table.ownerKey, table.id),
    ownerUpdatedIdx: index("people_owner_updated_idx").on(
      table.ownerKey,
      table.updatedAt.desc(),
      table.id,
    ),
    ownerNormalizedNameIdx: index("people_owner_normalized_name_idx").on(
      table.ownerKey,
      table.normalizedDisplayName,
      table.id,
    ),
  }),
);

export type PersonContactChannel = {
  kind: string;
  value: string;
  label?: string;
};
export type Person = typeof people.$inferSelect;

export const personAliases = pgTable(
  "person_aliases",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    personId: uuid("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    alias: text("alias").notNull(),
    normalizedAlias: text("normalized_alias").notNull(),
    sourceItemId: uuid("source_item_id").references(() => contentItems.id, {
      onDelete: "restrict",
    }),
    sourceItemVersion: integer("source_item_version"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    personAliasUnique: uniqueIndex(
      "person_aliases_person_normalized_unique",
    ).on(table.personId, table.normalizedAlias),
    ownerNormalizedIdx: index("person_aliases_owner_normalized_idx").on(
      table.ownerKey,
      table.normalizedAlias,
      table.personId,
    ),
  }),
);

export type PersonAlias = typeof personAliases.$inferSelect;

export const personFieldSources = pgTable(
  "person_field_sources",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    personId: uuid("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    fieldName: text("field_name").notNull(),
    fieldKey: text("field_key"),
    sourceItemId: uuid("source_item_id")
      .notNull()
      .references(() => contentItems.id, { onDelete: "restrict" }),
    sourceItemVersion: integer("source_item_version"),
    sourceLocator: text("source_locator"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    personFieldSourceUnique: uniqueIndex("person_field_sources_unique").on(
      table.personId,
      table.fieldName,
      table.fieldKey,
      table.sourceItemId,
    ),
    personFieldSourceIdx: index("person_field_sources_person_idx").on(
      table.personId,
      table.fieldName,
      table.createdAt,
      table.id,
    ),
  }),
);

export type PersonFieldSource = typeof personFieldSources.$inferSelect;

export const personVersions = pgTable(
  "person_versions",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    personId: uuid("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    displayName: text("display_name").notNull(),
    normalizedDisplayName: text("normalized_display_name").notNull(),
    organization: text("organization"),
    contactChannels: jsonb("contact_channels")
      .$type<PersonContactChannel[]>()
      .notNull()
      .default([]),
    notes: text("notes").notNull().default(""),
    aliases: jsonb("aliases").$type<string[]>().notNull().default([]),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    personVersionUnique: uniqueIndex(
      "person_versions_person_version_unique",
    ).on(table.personId, table.version),
  }),
);

export type PersonVersion = typeof personVersions.$inferSelect;

export const personMergeCandidates = pgTable(
  "person_merge_candidates",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    leftPersonId: uuid("left_person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    rightPersonId: uuid("right_person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    evidence: jsonb("evidence")
      .$type<PersonMatchEvidence[]>()
      .notNull()
      .default([]),
    status: text("status").notNull().default("pending"),
    version: integer("version").notNull().default(1),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    ownerPairIdx: index("person_merge_candidates_owner_order_idx").on(
      table.ownerKey,
      table.leftPersonId,
      table.rightPersonId,
    ),
    ownerPairUnique: uniqueIndex(
      "person_merge_candidates_owner_pair_unique",
    ).on(table.ownerKey, table.leftPersonId, table.rightPersonId),
  }),
);

export type PersonMatchEvidence = {
  normalizedValue: string;
  leftFields: string[];
  rightFields: string[];
};
export type PersonMergeCandidate = typeof personMergeCandidates.$inferSelect;

export const personIdentityDecisions = pgTable(
  "person_identity_decisions",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => personMergeCandidates.id, { onDelete: "cascade" }),
    requestId: uuid("request_id").notNull().unique(),
    fromStatus: text("from_status").notNull(),
    toStatus: text("to_status").notNull(),
    candidateVersion: integer("candidate_version").notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    candidateIdx: index("person_identity_decisions_candidate_idx").on(
      table.candidateId,
      table.decidedAt,
      table.id,
    ),
  }),
);

export type PersonIdentityDecision =
  typeof personIdentityDecisions.$inferSelect;

export const contentAssetBlobs = pgTable(
  "content_asset_blobs",
  {
    ownerKey: text("owner_key").notNull().default("local"),
    checksumSha256: text("checksum_sha256").notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    state: text("state").notNull(),
    stagingName: text("staging_name"),
    storageFormat: text("storage_format").notNull().default("raw"),
    // SQL migration 0066 fills these for legacy raw rows in a trigger. The
    // Drizzle defaults keep old raw writers source-compatible during rollout.
    storedChecksumSha256: text("stored_checksum_sha256").notNull().default(""),
    storedByteSize: bigint("stored_byte_size", { mode: "number" })
      .notNull()
      .default(0),
    originalMediaType: text("original_media_type"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    primary: primaryKey({ columns: [table.ownerKey, table.checksumSha256] }),
  }),
);

export type ContentAssetBlob = typeof contentAssetBlobs.$inferSelect;

export const contentItemAttachments = pgTable(
  "content_item_attachments",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    contentItemId: uuid("content_item_id")
      .notNull()
      .references(() => contentItems.id, { onDelete: "cascade" }),
    sourceKey: text("source_key").notNull(),
    originalReference: text("original_reference").notNull(),
    sourceMediaType: text("source_media_type"),
    detectedMediaType: text("detected_media_type").notNull(),
    checksumSha256: text("checksum_sha256").notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    position: integer("position").notNull(),
    caption: text("caption"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    blobFk: foreignKey({
      columns: [table.ownerKey, table.checksumSha256],
      foreignColumns: [
        contentAssetBlobs.ownerKey,
        contentAssetBlobs.checksumSha256,
      ],
      name: "content_item_attachments_blob_fk",
    }),
    itemPositionIdx: index("content_item_attachments_item_position_idx").on(
      table.ownerKey,
      table.contentItemId,
      table.position,
    ),
    checksumIdx: index("content_item_attachments_checksum_idx").on(
      table.ownerKey,
      table.checksumSha256,
    ),
    ownerItemIdUnique: unique(
      "content_item_attachments_owner_item_id_unique",
    ).on(table.ownerKey, table.contentItemId, table.id),
  }),
);

export type ContentItemAttachment = typeof contentItemAttachments.$inferSelect;

export const attachmentUploadSessions = pgTable(
  "attachment_upload_sessions",
  {
    ownerKey: text("owner_key").notNull().default("local"),
    id: uuid("id").primaryKey(),
    requestId: uuid("request_id").notNull(),
    contentItemId: uuid("content_item_id").notNull(),
    sourceKey: text("source_key").notNull(),
    originalReference: text("original_reference").notNull(),
    sourceMediaType: text("source_media_type"),
    detectedMediaType: text("detected_media_type").notNull(),
    checksumSha256: text("checksum_sha256").notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    originalChecksumSha256: text("original_checksum_sha256"),
    originalByteSize: bigint("original_byte_size", { mode: "number" }),
    wireEncoding: text("wire_encoding").notNull().default("identity"),
    position: integer("position").notNull(),
    caption: text("caption"),
    receivedBytes: bigint("received_bytes", { mode: "number" })
      .notNull()
      .default(0),
    state: text("state").notNull().default("open"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    itemFk: foreignKey({
      columns: [table.ownerKey, table.contentItemId],
      foreignColumns: [contentItems.ownerKey, contentItems.id],
      name: "attachment_upload_sessions_item_fk",
    }),
    requestUnique: unique("attachment_upload_sessions_request_unique").on(
      table.ownerKey,
      table.requestId,
    ),
    itemSourceUnique: unique(
      "attachment_upload_sessions_item_source_unique",
    ).on(table.ownerKey, table.contentItemId, table.sourceKey),
    expiryIdx: index("attachment_upload_sessions_expiry_idx").on(
      table.state,
      table.expiresAt,
    ),
  }),
);

export type AttachmentUploadSession =
  typeof attachmentUploadSessions.$inferSelect;

export const contentItemGalleryOccurrences = pgTable(
  "content_item_gallery_occurrences",
  {
    ownerKey: text("owner_key").notNull().default("local"),
    occurrenceKey: text("occurrence_key").notNull(),
    contentItemId: uuid("content_item_id").notNull(),
    sourceVersion: integer("source_version").notNull(),
    sourceChecksumSha256: text("source_checksum_sha256").notNull(),
    occurrenceLocator: text("occurrence_locator").notNull(),
    sourcePosition: integer("source_position").notNull(),
    rawReference: text("raw_reference").notNull(),
    rawTarget: text("raw_target"),
    rawFragment: text("raw_fragment"),
    rawPipe: text("raw_pipe"),
    caption: text("caption"),
    altText: text("alt_text"),
    confirmedWidth: integer("confirmed_width"),
    status: text("status").notNull(),
    attachmentId: uuid("attachment_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    primary: primaryKey({ columns: [table.ownerKey, table.occurrenceKey] }),
    itemPositionUnique: unique("gallery_occurrences_item_position_unique").on(
      table.ownerKey,
      table.contentItemId,
      table.sourcePosition,
    ),
    itemAttachmentUnique: unique(
      "gallery_occurrences_item_attachment_unique",
    ).on(table.ownerKey, table.contentItemId, table.attachmentId),
    itemPositionIdx: index("gallery_occurrences_item_position_idx").on(
      table.ownerKey,
      table.contentItemId,
      table.sourcePosition,
    ),
    noteFk: foreignKey({
      columns: [table.ownerKey, table.contentItemId],
      foreignColumns: [contentItems.ownerKey, contentItems.id],
      name: "gallery_occurrences_note_fk",
    }).onDelete("cascade"),
    attachmentFk: foreignKey({
      columns: [table.ownerKey, table.contentItemId, table.attachmentId],
      foreignColumns: [
        contentItemAttachments.ownerKey,
        contentItemAttachments.contentItemId,
        contentItemAttachments.id,
      ],
      name: "gallery_occurrences_attachment_fk",
    }).onDelete("restrict"),
  }),
);

export type ContentItemGalleryOccurrence =
  typeof contentItemGalleryOccurrences.$inferSelect;

export const projectAreas = pgTable("project_areas", {
  id: uuid("id").primaryKey(),
  ownerKey: text("owner_key").notNull().default("local"),
  requestId: uuid("request_id").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  version: integer("version").notNull().default(1),
});

export const projects = pgTable("projects", {
  id: uuid("id").primaryKey(),
  ownerKey: text("owner_key").notNull().default("local"),
  requestId: uuid("request_id").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  state: text("state").notNull().default("idea"),
  archivedFromState: text("archived_from_state"),
  lastDecision: text("last_decision").notNull().default(""),
  nextAction: text("next_action").notNull().default(""),
  checkpointAt: timestamp("checkpoint_at", { withTimezone: true }),
  sourceTemplateId: uuid("source_template_id"),
  sourceTemplateKind: text("source_template_kind"),
  sourceTemplateVersion: integer("source_template_version"),
  priority: integer("priority").notNull().default(0),
  targetStartDate: pgDate("target_start_date", { mode: "string" }),
  targetEndDate: pgDate("target_end_date", { mode: "string" }),
  parentProjectId: uuid("parent_project_id"),
  areaId: uuid("area_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  version: integer("version").notNull().default(1),
});

export const questGroups = pgTable("quest_groups", {
  id: uuid("id").primaryKey(),
  ownerKey: text("owner_key").notNull().default("local"),
  requestId: uuid("request_id").notNull().unique(),
  projectId: uuid("project_id"),
  title: text("title").notNull(),
  notes: text("notes").notNull().default(""),
  legacyRootTaskId: uuid("legacy_root_task_id").unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  version: integer("version").notNull().default(1),
});

export const recurringTasks = pgTable(
  "recurring_tasks",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull(),
    title: text("title").notNull(),
    projectId: uuid("project_id"),
    questGroupId: uuid("quest_group_id"),
    legacyRecurrenceId: uuid("legacy_recurrence_id"),
    legacyTemplateId: uuid("legacy_template_id"),
    legacyTemplateVersion: integer("legacy_template_version"),
    timezone: text("timezone").notNull(),
    startDate: pgDate("start_date", { mode: "string" }).notNull(),
    endDate: pgDate("end_date", { mode: "string" }),
    frequency: text("frequency").notNull(),
    scheduleInterval: integer("schedule_interval").notNull(),
    weekdays: text("weekdays").array().notNull().default(sql`'{}'::text[]`),
    monthDay: text("month_day"),
    dueOffsetDays: integer("due_offset_days").notNull(),
    state: text("state").notNull().default("waiting_to_schedule"),
    archivedFromState: text("archived_from_state"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    lastSatisfiedOn: pgDate("last_satisfied_on", { mode: "string" }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    ownerIdUnique: unique("recurring_tasks_owner_id_uq").on(table.ownerKey, table.id),
    ownerRequestUnique: unique("recurring_tasks_owner_request_id_uq").on(table.ownerKey, table.requestId),
    legacyRecurrenceUnique: unique("recurring_tasks_legacy_recurrence_id_uq").on(table.legacyRecurrenceId),
    ownerStateCreatedIdx: index("recurring_tasks_owner_state_created_idx").on(
      table.ownerKey, table.state, table.createdAt, table.id,
    ),
    scheduleValid: check(
      "recurring_tasks_weekdays_ck",
      sql`momentum_recurrence_weekdays_valid(${table.weekdays}) AND (
        (${table.frequency} = 'weekly' AND cardinality(${table.weekdays}) > 0 AND ${table.monthDay} IS NULL)
        OR (${table.frequency} = 'daily' AND cardinality(${table.weekdays}) = 0 AND ${table.monthDay} IS NULL)
        OR (${table.frequency} = 'monthly' AND cardinality(${table.weekdays}) = 0 AND ${table.monthDay} IS NOT NULL)
      )`,
    ),
    archiveStateValid: check(
      "recurring_tasks_archive_state_ck",
      sql`(${table.state} = 'archived' AND ${table.archivedAt} IS NOT NULL AND ${table.archivedFromState} IS NOT NULL)
        OR (${table.state} <> 'archived' AND ${table.archivedAt} IS NULL AND ${table.archivedFromState} IS NULL)`,
    ),
    ownerProjectFk: foreignKey({
      name: "recurring_tasks_owner_project_fk",
      columns: [table.ownerKey, table.projectId],
      foreignColumns: [projects.ownerKey, projects.id],
    }),
    ownerQuestGroupFk: foreignKey({
      name: "recurring_tasks_owner_quest_group_fk",
      columns: [table.ownerKey, table.questGroupId],
      foreignColumns: [questGroups.ownerKey, questGroups.id],
    }),
  }),
);
export type RecurringTask = typeof recurringTasks.$inferSelect;

export const recurringTaskOccurrences = pgTable(
  "recurring_task_occurrences",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    recurringTaskId: uuid("recurring_task_id").notNull(),
    occurrenceKey: text("occurrence_key").notNull(),
    scheduledOn: pgDate("scheduled_on", { mode: "string" }).notNull(),
    dueOn: pgDate("due_on", { mode: "string" }).notNull(),
    state: text("state").notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    ownerIdUnique: unique("recurring_task_occurrences_owner_id_uq").on(table.ownerKey, table.id),
    taskOccurrenceUnique: unique("recurring_task_occurrences_owner_task_key_uq").on(
      table.ownerKey, table.recurringTaskId, table.occurrenceKey,
    ),
    ownerTaskFk: foreignKey({
      name: "recurring_task_occurrences_owner_task_fk",
      columns: [table.ownerKey, table.recurringTaskId],
      foreignColumns: [recurringTasks.ownerKey, recurringTasks.id],
    }),
    oneOpenPerTask: uniqueIndex("recurring_task_occurrences_one_open_uq")
      .on(table.ownerKey, table.recurringTaskId)
      .where(sql`${table.state} = 'needs_doing'`),
    ownerTaskDateIdx: index("recurring_task_occurrences_owner_task_date_idx").on(
      table.ownerKey, table.recurringTaskId, table.scheduledOn.desc(), table.id,
    ),
  }),
);
export type RecurringTaskOccurrence = typeof recurringTaskOccurrences.$inferSelect;

export const recurringTaskReceipts = pgTable(
  "recurring_task_receipts",
  {
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull(),
    command: text("command").notNull(),
    taskId: uuid("task_id").notNull(),
    payloadHash: text("payload_hash").notNull(),
    resultJson: jsonb("result_json").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    primaryKey: primaryKey({ columns: [table.ownerKey, table.requestId] }),
  }),
);
export const quests = pgTable("quests", {
  id: uuid("id").primaryKey(),
  ownerKey: text("owner_key").notNull().default("local"),
  requestId: uuid("request_id").notNull().unique(),
  projectId: uuid("project_id"),
  title: text("title").notNull(),
  notes: text("notes").notNull().default(""),
  estimateMinutes: integer("estimate_minutes"),
  status: text("status").notNull().default("ready"),
  blockedReason: text("blocked_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  version: integer("version").notNull().default(1),
  sourceItemId: uuid("source_item_id"),
  parentQuestId: uuid("parent_quest_id"),
  questGroupId: uuid("quest_group_id"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  taskRequestDigest: text("task_request_digest"),
  milestoneId: uuid("milestone_id"),
  sourceTemplateId: uuid("source_template_id"),
  sourceTemplateKind: text("source_template_kind"),
  sourceTemplateVersion: integer("source_template_version"),
  priority: integer("priority").notNull().default(0),
  targetStartDate: pgDate("target_start_date", { mode: "string" }),
  targetEndDate: pgDate("target_end_date", { mode: "string" }),
});

export const personInteractions = pgTable(
  "person_interactions",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull().unique(),
    requestPayloadHash: text("request_payload_hash").notNull(),
    personId: uuid("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    summary: text("summary").notNull(),
    channel: text("channel").notNull(),
    followUpOn: pgDate("follow_up_on", { mode: "string" }),
    followUpStatus: text("follow_up_status").notNull().default("none"),
    followUpSnoozedUntil: pgDate("follow_up_snoozed_until", {
      mode: "string",
    }),
    followUpCompletedAt: timestamp("follow_up_completed_at", {
      withTimezone: true,
    }),
    sourceItemId: uuid("source_item_id").references(() => contentItems.id, {
      onDelete: "restrict",
    }),
    sourceItemVersion: integer("source_item_version"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    ownerPersonIdUnique: unique("person_interactions_owner_person_id_uq").on(
      table.ownerKey,
      table.personId,
      table.id,
    ),
    ownerPersonOccurredIdx: index(
      "person_interactions_owner_person_occurred_idx",
    ).on(table.ownerKey, table.personId, table.occurredAt.desc(), table.id),
    ownerFollowUpIdx: index("person_interactions_owner_follow_up_idx").on(
      table.ownerKey,
      table.followUpOn,
      table.id,
    ),
    ownerSourceIdx: index("person_interactions_owner_source_idx").on(
      table.ownerKey,
      table.sourceItemId,
      table.id,
    ),
    sourcePairCheck: check(
      "person_interactions_source_pair_ck",
      sql`(${table.sourceItemId} IS NULL) = (${table.sourceItemVersion} IS NULL)`,
    ),
    followUpStateCheck: check(
      "person_interactions_follow_up_state_ck",
      sql`(
        (${table.followUpStatus} = 'none' AND ${table.followUpOn} IS NULL
          AND ${table.followUpSnoozedUntil} IS NULL
          AND ${table.followUpCompletedAt} IS NULL)
        OR (${table.followUpStatus} = 'pending' AND ${table.followUpOn} IS NOT NULL
          AND ${table.followUpSnoozedUntil} IS NULL
          AND ${table.followUpCompletedAt} IS NULL)
        OR (${table.followUpStatus} = 'snoozed' AND ${table.followUpOn} IS NOT NULL
          AND ${table.followUpSnoozedUntil} IS NOT NULL
          AND ${table.followUpCompletedAt} IS NULL)
        OR (${table.followUpStatus} = 'completed' AND ${table.followUpOn} IS NOT NULL
          AND ${table.followUpSnoozedUntil} IS NULL
          AND ${table.followUpCompletedAt} IS NOT NULL)
      )`,
    ),
  }),
);

export type PersonInteraction = typeof personInteractions.$inferSelect;

export const personInteractionVersions = pgTable(
  "person_interaction_versions",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    interactionId: uuid("interaction_id")
      .notNull()
      .references(() => personInteractions.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    summary: text("summary").notNull(),
    channel: text("channel").notNull(),
    followUpOn: pgDate("follow_up_on", { mode: "string" }),
    followUpStatus: text("follow_up_status").notNull().default("none"),
    followUpSnoozedUntil: pgDate("follow_up_snoozed_until", {
      mode: "string",
    }),
    followUpCompletedAt: timestamp("follow_up_completed_at", {
      withTimezone: true,
    }),
    sourceItemId: uuid("source_item_id").references(() => contentItems.id, {
      onDelete: "restrict",
    }),
    sourceItemVersion: integer("source_item_version"),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    interactionVersionUnique: uniqueIndex(
      "person_interaction_versions_interaction_version_uq",
    ).on(table.interactionId, table.version),
    ownerInteractionVersionUnique: unique(
      "person_interaction_versions_owner_interaction_version_uq",
    ).on(table.ownerKey, table.interactionId, table.version),
    sourcePairCheck: check(
      "person_interaction_versions_source_pair_ck",
      sql`(${table.sourceItemId} IS NULL) = (${table.sourceItemVersion} IS NULL)`,
    ),
    followUpStateCheck: check(
      "person_interaction_versions_follow_up_state_ck",
      sql`(
        (${table.followUpStatus} = 'none' AND ${table.followUpOn} IS NULL
          AND ${table.followUpSnoozedUntil} IS NULL
          AND ${table.followUpCompletedAt} IS NULL)
        OR (${table.followUpStatus} = 'pending' AND ${table.followUpOn} IS NOT NULL
          AND ${table.followUpSnoozedUntil} IS NULL
          AND ${table.followUpCompletedAt} IS NULL)
        OR (${table.followUpStatus} = 'snoozed' AND ${table.followUpOn} IS NOT NULL
          AND ${table.followUpSnoozedUntil} IS NOT NULL
          AND ${table.followUpCompletedAt} IS NULL)
        OR (${table.followUpStatus} = 'completed' AND ${table.followUpOn} IS NOT NULL
          AND ${table.followUpSnoozedUntil} IS NULL
          AND ${table.followUpCompletedAt} IS NOT NULL)
      )`,
    ),
  }),
);

export type PersonInteractionVersion =
  typeof personInteractionVersions.$inferSelect;

export const personFollowUpActions = pgTable(
  "person_follow_up_actions",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    personId: uuid("person_id").notNull(),
    interactionId: uuid("interaction_id").notNull(),
    requestId: uuid("request_id").notNull().unique(),
    action: text("action").notNull(),
    expectedVersion: integer("expected_version").notNull(),
    expectedFollowUpOn: pgDate("expected_follow_up_on", { mode: "string" }),
    expectedSnoozedUntil: pgDate("expected_snoozed_until", {
      mode: "string",
    }),
    requestedFollowUpOn: pgDate("requested_follow_up_on", {
      mode: "string",
    }),
    requestedSnoozedUntil: pgDate("requested_snoozed_until", {
      mode: "string",
    }),
    resultingVersion: integer("resulting_version").notNull(),
    fromStatus: text("from_status").notNull(),
    toStatus: text("to_status").notNull(),
    fromFollowUpOn: pgDate("from_follow_up_on", { mode: "string" }),
    toFollowUpOn: pgDate("to_follow_up_on", { mode: "string" }),
    snoozedUntil: pgDate("snoozed_until", { mode: "string" }),
    payloadHash: text("payload_hash").notNull(),
    resultChecksum: text("result_checksum").notNull(),
    resultCreatedAt: timestamp("result_created_at", {
      withTimezone: true,
    }).notNull(),
    resultUpdatedAt: timestamp("result_updated_at", {
      withTimezone: true,
    }).notNull(),
    calendarOn: pgDate("calendar_on", { mode: "string" }).notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    interactionIdx: index("person_follow_up_actions_interaction_idx").on(
      table.ownerKey,
      table.interactionId,
      table.resultingVersion,
    ),
    interactionResultVersionUnique: unique(
      "person_follow_up_actions_interaction_version_uq",
    ).on(table.ownerKey, table.interactionId, table.resultingVersion),
    personForeignKey: foreignKey({
      columns: [table.ownerKey, table.personId],
      foreignColumns: [people.ownerKey, people.id],
      name: "person_follow_up_actions_person_fk",
    }),
    interactionForeignKey: foreignKey({
      columns: [table.ownerKey, table.personId, table.interactionId],
      foreignColumns: [
        personInteractions.ownerKey,
        personInteractions.personId,
        personInteractions.id,
      ],
      name: "person_follow_up_actions_interaction_fk",
    }),
    snapshotForeignKey: foreignKey({
      columns: [table.ownerKey, table.interactionId, table.resultingVersion],
      foreignColumns: [
        personInteractionVersions.ownerKey,
        personInteractionVersions.interactionId,
        personInteractionVersions.version,
      ],
      name: "person_follow_up_actions_snapshot_fk",
    }),
    expectedVersionCheck: check(
      "person_follow_up_actions_expected_version_ck",
      sql`${table.expectedVersion} > 0`,
    ),
    resultingVersionCheck: check(
      "person_follow_up_actions_resulting_version_ck",
      sql`${table.resultingVersion} = ${table.expectedVersion} + 1`,
    ),
    ownerCheck: check(
      "person_follow_up_actions_owner_ck",
      sql`${table.ownerKey} = 'local'`,
    ),
    actionCheck: check(
      "person_follow_up_actions_action_ck",
      sql`${table.action} IN ('snooze', 'complete', 'reschedule')`,
    ),
    statusCheck: check(
      "person_follow_up_actions_status_ck",
      sql`${table.fromStatus} IN ('none', 'pending', 'snoozed', 'completed') AND ${table.toStatus} IN ('none', 'pending', 'snoozed', 'completed')`,
    ),
    payloadHashCheck: check(
      "person_follow_up_actions_payload_hash_ck",
      sql`${table.payloadHash} ~ '^[a-f0-9]{64}$'`,
    ),
    resultChecksumCheck: check(
      "person_follow_up_actions_result_checksum_ck",
      sql`${table.resultChecksum} ~ '^[a-f0-9]{64}$'`,
    ),
  }),
);

export type PersonFollowUpAction = typeof personFollowUpActions.$inferSelect;

export const personInteractionSources = pgTable(
  "person_interaction_sources",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    interactionId: uuid("interaction_id")
      .notNull()
      .references(() => personInteractions.id, { onDelete: "cascade" }),
    fieldName: text("field_name").notNull(),
    fieldKey: text("field_key").notNull().default(""),
    sourceItemId: uuid("source_item_id")
      .notNull()
      .references(() => contentItems.id, { onDelete: "restrict" }),
    sourceItemVersion: integer("source_item_version").notNull(),
    sourceLocator: text("source_locator").notNull().default(""),
    importBatchKey: text("import_batch_key"),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    interactionIdx: index("person_interaction_sources_interaction_idx").on(
      table.ownerKey,
      table.interactionId,
      table.recordedAt,
      table.id,
    ),
  }),
);

export type PersonInteractionSource =
  typeof personInteractionSources.$inferSelect;

export const personRelationships = pgTable(
  "person_relationships",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull().unique(),
    personId: uuid("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "restrict" }),
    libraryItemId: uuid("library_item_id").references(() => contentItems.id, {
      onDelete: "restrict",
    }),
    projectId: uuid("project_id").references(() => projects.id, {
      onDelete: "restrict",
    }),
    questId: uuid("quest_id").references(() => quests.id, {
      onDelete: "restrict",
    }),
    version: integer("version").notNull().default(1),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedRequestId: uuid("removed_request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    ownerPersonIdx: index("person_relationships_owner_person_idx").on(
      table.ownerKey,
      table.personId,
      table.removedAt,
      table.id,
    ),
    targetCheck: check(
      "person_relationships_target_ck",
      sql`num_nonnulls(${table.libraryItemId}, ${table.projectId}, ${table.questId}) = 1`,
    ),
    removalPairCheck: check(
      "person_relationships_removal_pair_ck",
      sql`(${table.removedAt} IS NULL) = (${table.removedRequestId} IS NULL)`,
    ),
  }),
);

export type PersonRelationship = typeof personRelationships.$inferSelect;

export const personRelationshipRemovals = pgTable(
  "person_relationship_removals",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => personRelationships.id, { onDelete: "restrict" }),
    relationshipVersion: integer("relationship_version").notNull(),
    requestId: uuid("request_id").notNull().unique(),
    removedAt: timestamp("removed_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    relationshipVersionUnique: uniqueIndex(
      "person_relationship_removals_relationship_version_uq",
    ).on(table.relationshipId, table.relationshipVersion),
    relationshipIdx: index("person_relationship_removals_relationship_idx").on(
      table.ownerKey,
      table.relationshipId,
      table.relationshipVersion,
      table.id,
    ),
  }),
);

export type PersonRelationshipRemoval =
  typeof personRelationshipRemovals.$inferSelect;

export const projectTemplates = pgTable(
  "project_templates",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    ownerRequest: unique().on(table.ownerKey, table.requestId),
    ownerId: unique().on(table.ownerKey, table.id),
  }),
);

export const questTemplates = pgTable(
  "quest_templates",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull(),
    projectTemplateId: uuid("project_template_id"),
    title: text("title").notNull(),
    notes: text("notes").notNull().default(""),
    estimateMinutes: integer("estimate_minutes"),
    blockedReason: text("blocked_reason"),
    position: integer("position").notNull().default(0),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    ownerRequest: unique().on(table.ownerKey, table.requestId),
    ownerId: unique().on(table.ownerKey, table.id),
  }),
);

export const templateApplyReceipts = pgTable(
  "template_apply_receipts",
  {
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull(),
    mode: text("mode").notNull(),
    projectTemplateId: uuid("project_template_id"),
    questTemplateId: uuid("quest_template_id"),
    templateVersion: integer("template_version").notNull(),
    payloadHash: text("payload_hash").notNull(),
    normalizedPayload: jsonb("normalized_payload")
      .$type<Record<string, unknown>>()
      .notNull(),
    targetProjectId: uuid("target_project_id"),
    targetProjectVersion: integer("target_project_version"),
    projectId: uuid("project_id"),
    questIds: uuid("quest_ids").array().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    primary: primaryKey({ columns: [table.ownerKey, table.requestId] }),
    ownerTemplate: index("template_apply_receipts_owner_template_idx").on(
      table.ownerKey,
      table.projectTemplateId,
      table.questTemplateId,
    ),
  }),
);

export const weeklyWeeks = pgTable(
  "weekly_weeks",
  {
    ownerKey: text("owner_key").notNull().default("local"),
    weekStart: pgDate("week_start", { mode: "string" }).notNull(),
    version: integer("version").notNull().default(1),
  },
  (table) => ({
    primary: primaryKey({ columns: [table.ownerKey, table.weekStart] }),
  }),
);

export const weeklyQuestMemberships = pgTable(
  "weekly_quest_memberships",
  {
    ownerKey: text("owner_key").notNull().default("local"),
    weekStart: pgDate("week_start", { mode: "string" }).notNull(),
    questId: uuid("quest_id").references(() => quests.id, {
      onDelete: "restrict",
    }),
    questGroupId: uuid("quest_group_id").references(() => questGroups.id, {
      onDelete: "restrict",
    }),
    position: integer("position").notNull(),
  },
  (table) => ({
    primary: primaryKey({
      columns: [table.ownerKey, table.weekStart, table.position],
    }),
    position: unique().on(table.ownerKey, table.weekStart, table.position),
  }),
);

export const weeklyRolloverReceipts = pgTable(
  "weekly_rollover_receipts",
  {
    ownerKey: text("owner_key").notNull().default("local"),
    weekStart: pgDate("week_start", { mode: "string" }).notNull(),
    previousWeekStart: pgDate("previous_week_start", {
      mode: "string",
    }).notNull(),
    processedCutoff: timestamp("processed_cutoff", {
      withTimezone: true,
    }).notNull(),
    carriedCount: integer("carried_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    primary: primaryKey({ columns: [table.ownerKey, table.weekStart] }),
  }),
);

export const questPrerequisites = pgTable("quest_prerequisites", {
  id: uuid("id").primaryKey(),
  ownerKey: text("owner_key").notNull().default("local"),
  requestId: uuid("request_id").notNull().unique(),
  projectId: uuid("project_id"),
  questId: uuid("quest_id").notNull(),
  prerequisiteQuestId: uuid("prerequisite_quest_id").notNull(),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  removeRequestId: uuid("remove_request_id").unique(),
});

export const projectMilestones = pgTable("project_milestones", {
  id: uuid("id").primaryKey(),
  ownerKey: text("owner_key").notNull().default("local"),
  requestId: uuid("request_id").notNull().unique(),
  projectId: uuid("project_id").notNull(),
  title: text("title").notNull(),
  position: integer("position").notNull(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  version: integer("version").notNull().default(1),
});

export const projectEvents = pgTable("project_events", {
  id: uuid("id").primaryKey(),
  ownerKey: text("owner_key").notNull().default("local"),
  projectId: uuid("project_id").notNull(),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload")
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

export const portfolioBatchReceipts = pgTable(
  "portfolio_batch_receipts",
  {
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    httpStatus: integer("http_status").notNull(),
    resultJson: jsonb("result_json").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    primary: primaryKey({ columns: [table.ownerKey, table.requestId] }),
  }),
);

export const questEvents = pgTable(
  "quest_events",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    questId: uuid("quest_id").notNull(),
    sequence: integer("sequence").notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    requestId: uuid("request_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    sequenceKey: unique().on(table.ownerKey, table.questId, table.sequence),
    questOwnerFk: foreignKey({
      columns: [table.ownerKey, table.questId],
      foreignColumns: [quests.ownerKey, quests.id],
      name: "quest_events_owner_quest_fk",
    }),
  }),
);

export const projectLibraryItems = pgTable("project_library_items", {
  projectId: uuid("project_id").notNull(),
  itemId: uuid("item_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

export const questLibraryItems = pgTable("quest_library_items", {
  questId: uuid("quest_id").notNull(),
  itemId: uuid("item_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

export const noteRelations = pgTable(
  "note_relations",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull().unique(),
    callerId: text("caller_id").notNull(),
    importId: text("import_id"),
    sourceItemId: uuid("source_item_id").notNull(),
    sourceVersion: integer("source_version").notNull(),
    sourceChecksum: text("source_checksum").notNull(),
    occurrenceLocator: text("occurrence_locator").notNull(),
    rawTarget: text("raw_target").notNull(),
    rawFragment: text("raw_fragment"),
    rawLabel: text("raw_label"),
    relationType: text("relation_type").notNull(),
    targetItemId: uuid("target_item_id"),
    targetStatus: text("target_status").notNull(),
    anchorStatus: text("anchor_status").notNull(),
    targetCandidateIds: uuid("target_candidate_ids")
      .array()
      .notNull()
      .default([]),
    relationStatus: text("relation_status").notNull().default("active"),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: integer("version").notNull().default(1),
  },
  (table) => ({
    sourceOrderIdx: index("note_relations_owner_source_order_idx").on(
      table.ownerKey,
      table.sourceItemId,
      table.occurrenceLocator,
      table.id,
    ),
    targetOrderIdx: index("note_relations_owner_target_order_idx").on(
      table.ownerKey,
      table.targetItemId,
      table.occurrenceLocator,
      table.id,
    ),
  }),
);

export type NoteRelation = typeof noteRelations.$inferSelect;

export const noteRelationResolutions = pgTable(
  "note_relation_resolutions",
  {
    ownerKey: text("owner_key").notNull().default("local"),
    relationId: uuid("relation_id")
      .notNull()
      .references(() => noteRelations.id, { onDelete: "cascade" }),
    resolvedVersion: integer("resolved_version").notNull(),
    sourceItemId: uuid("source_item_id")
      .notNull()
      .references(() => contentItems.id, { onDelete: "restrict" }),
    sourceVersion: integer("source_version").notNull(),
    sourceChecksum: text("source_checksum").notNull(),
    occurrenceLocator: text("occurrence_locator").notNull(),
    rawTarget: text("raw_target").notNull(),
    priorTargetItemId: uuid("prior_target_item_id"),
    priorTargetStatus: text("prior_target_status").notNull(),
    priorAnchorStatus: text("prior_anchor_status").notNull(),
    priorTargetCandidateIds: uuid("prior_target_candidate_ids")
      .array()
      .notNull()
      .default([]),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    primaryKey: primaryKey({ columns: [table.ownerKey, table.relationId] }),
    relationVersionIdx: index("note_relation_resolutions_version_idx").on(
      table.relationId,
      table.resolvedVersion,
    ),
  }),
);

export type NoteRelationResolution =
  typeof noteRelationResolutions.$inferSelect;

export const importBatches = pgTable(
  "import_batches",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    schemaVersion: integer("schema_version").notNull(),
    sourceKind: text("source_kind").notNull(),
    fixtureRevision: text("fixture_revision").notNull(),
    sourceFingerprint: text("source_fingerprint").notNull(),
    manifestChecksum: text("manifest_checksum").notNull(),
    mappingFingerprint: text("mapping_fingerprint").notNull(),
    permissionSnapshot: jsonb("permission_snapshot")
      .$type<Record<string, unknown>>()
      .notNull(),
    permissionSnapshotChecksum: text("permission_snapshot_checksum").notNull(),
    state: text("state").notNull().default("pending"),
    expectedCounts: jsonb("expected_counts")
      .$type<Record<string, number>>()
      .notNull()
      .default({}),
    actualCounts: jsonb("actual_counts")
      .$type<Record<string, number>>()
      .notNull()
      .default({}),
    leaseOwner: text("lease_owner"),
    leaseFence: bigint("lease_fence", { mode: "number" }).notNull().default(0),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    applyReceiptChecksum: text("apply_receipt_checksum"),
    rollbackReceiptChecksum: text("rollback_receipt_checksum"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
    rolledBackAt: timestamp("rolled_back_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    identityIdx: unique("import_batches_identity_idx").on(
      table.ownerKey,
      table.sourceKind,
      table.sourceFingerprint,
      table.manifestChecksum,
      table.mappingFingerprint,
    ),
  }),
);

export type ImportBatch = typeof importBatches.$inferSelect;

export const importLedgerEntries = pgTable(
  "import_ledger_entries",
  {
    id: uuid("id").primaryKey(),
    batchId: uuid("batch_id").notNull(),
    sequence: integer("sequence").notNull(),
    sourceKey: text("source_key").notNull(),
    entryKind: text("entry_kind").notNull(),
    sourcePath: text("source_path").notNull(),
    sourceChecksum: text("source_checksum").notNull(),
    occurrenceLocator: text("occurrence_locator"),
    destinationKind: text("destination_kind"),
    destinationId: uuid("destination_id"),
    canonicalRelationId: uuid("canonical_relation_id"),
    plannedFingerprint: text("planned_fingerprint").notNull(),
    observedVersion: integer("observed_version"),
    decision: text("decision").notNull(),
    status: text("status").notNull().default("planned"),
    candidateDestinations: jsonb("candidate_destinations")
      .$type<unknown[]>()
      .notNull()
      .default([]),
    provenance: jsonb("provenance")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    beforeSnapshot: jsonb("before_snapshot").$type<Record<
      string,
      unknown
    > | null>(),
    afterSnapshot: jsonb("after_snapshot").$type<Record<
      string,
      unknown
    > | null>(),
    reasonCode: text("reason_code"),
    reasonEvidence: jsonb("reason_evidence")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    retryClass: text("retry_class"),
    operationReceiptChecksum: text("operation_receipt_checksum"),
    blobChecksumSha256: text("blob_checksum_sha256"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    batchIdUnique: unique("import_ledger_entries_batch_id_unique").on(
      table.batchId,
      table.id,
    ),
    batchSequenceUnique: unique(
      "import_ledger_entries_batch_sequence_unique",
    ).on(table.batchId, table.sequence),
    batchEntrySequenceUnique: unique(
      "import_ledger_entries_batch_entry_sequence_unique",
    ).on(table.batchId, table.id, table.sequence),
    batchFk: foreignKey({
      name: "import_ledger_entries_batch_fk",
      columns: [table.batchId],
      foreignColumns: [importBatches.id],
    }),
    batchStatusIdx: index("import_ledger_batch_status_idx").on(
      table.batchId,
      table.status,
      table.sequence,
    ),
    blobChecksumIdx: index("import_ledger_blob_checksum_idx").on(
      table.blobChecksumSha256,
    ),
  }),
);

export type ImportLedgerEntry = typeof importLedgerEntries.$inferSelect;

export const importBlobLeases = pgTable(
  "import_blob_leases",
  {
    ownerKey: text("owner_key").notNull().default("local"),
    batchId: uuid("batch_id").notNull(),
    checksumSha256: text("checksum_sha256").notNull(),
    leaseOwner: text("lease_owner").notNull(),
    leaseFence: bigint("lease_fence", { mode: "number" }).notNull(),
    state: text("state").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    renewedAt: timestamp("renewed_at", { withTimezone: true }).notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    sourceChecksum: text("source_checksum").notNull(),
    sourceKey: text("source_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    primary: primaryKey({
      columns: [table.ownerKey, table.batchId, table.checksumSha256],
    }),
    batchFk: foreignKey({
      name: "import_blob_leases_batch_fk",
      columns: [table.batchId],
      foreignColumns: [importBatches.id],
    }),
    checksumStateIdx: index("import_blob_leases_checksum_state_idx").on(
      table.ownerKey,
      table.checksumSha256,
      table.state,
      table.expiresAt,
    ),
  }),
);

export type ImportBlobLease = typeof importBlobLeases.$inferSelect;

export const importOperationReceipts = pgTable(
  "import_operation_receipts",
  {
    id: uuid("id").primaryKey(),
    batchId: uuid("batch_id").notNull(),
    sequence: integer("sequence").notNull(),
    entryId: uuid("entry_id").notNull(),
    operation: text("operation").notNull(),
    requestId: uuid("request_id").notNull().unique(),
    beforeFingerprint: text("before_fingerprint"),
    afterFingerprint: text("after_fingerprint"),
    result: text("result").notNull(),
    reasonCode: text("reason_code"),
    receiptChecksum: text("receipt_checksum").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    batchFk: foreignKey({
      name: "import_operation_receipts_batch_fk",
      columns: [table.batchId],
      foreignColumns: [importBatches.id],
    }),
    entrySequenceBatchFk: foreignKey({
      name: "import_receipts_entry_sequence_batch_fk",
      columns: [table.batchId, table.entryId, table.sequence],
      foreignColumns: [
        importLedgerEntries.batchId,
        importLedgerEntries.id,
        importLedgerEntries.sequence,
      ],
    }),
    operationEntryIdx: unique("import_receipts_batch_operation_entry_idx").on(
      table.batchId,
      table.operation,
      table.entryId,
    ),
    operationSequenceIdx: unique(
      "import_receipts_batch_operation_sequence_idx",
    ).on(table.batchId, table.operation, table.sequence),
    batchSequenceIdx: index("import_receipts_batch_sequence_idx").on(
      table.batchId,
      table.sequence,
      table.operation,
    ),
  }),
);

export type ImportOperationReceipt =
  typeof importOperationReceipts.$inferSelect;

export const reviewCollections = pgTable(
  "review_collections",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull().unique(),
    name: text("name").notNull(),
    status: text("status").notNull().default("active"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    ownerIdUnique: unique("review_collections_owner_id_unique").on(
      table.ownerKey,
      table.id,
    ),
    ownerStatusIdx: index("review_collections_owner_status_idx").on(
      table.ownerKey,
      table.status,
      table.updatedAt,
      table.id,
    ),
  }),
);

export const reviewCollectionMembers = pgTable(
  "review_collection_members",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    collectionId: uuid("collection_id").notNull(),
    itemId: uuid("item_id").notNull(),
    position: integer("position").notNull(),
    itemVersion: integer("item_version").notNull(),
    itemStatus: text("item_status").notNull(),
    memberStatus: text("member_status").notNull().default("active"),
    origin: text("origin").notNull().default("manual"),
    decision: text("decision").notNull().default("pending"),
    decisionAt: timestamp("decision_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    collectionItemUnique: unique(
      "review_collection_members_owner_collection_item_unique",
    ).on(table.ownerKey, table.collectionId, table.itemId),
    itemIdx: index("review_collection_members_item_idx").on(
      table.ownerKey,
      table.itemId,
      table.collectionId,
    ),
    collectionFk: foreignKey({
      columns: [table.ownerKey, table.collectionId],
      foreignColumns: [reviewCollections.ownerKey, reviewCollections.id],
      name: "review_collection_members_collection_fk",
    }),
    itemFk: foreignKey({
      columns: [table.ownerKey, table.itemId],
      foreignColumns: [contentItems.ownerKey, contentItems.id],
      name: "review_collection_members_item_fk",
    }),
  }),
);

export const reviewCollectionActionReceipts = pgTable(
  "review_collection_action_receipts",
  {
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull(),
    collectionId: uuid("collection_id").notNull(),
    action: text("action").notNull(),
    payloadHash: text("payload_hash").notNull(),
    result: jsonb("result")
      .$type<{ collectionId: string; collectionVersion: number }>()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    primary: primaryKey({ columns: [table.ownerKey, table.requestId] }),
    collectionFk: foreignKey({
      columns: [table.ownerKey, table.collectionId],
      foreignColumns: [reviewCollections.ownerKey, reviewCollections.id],
      name: "review_collection_receipts_collection_fk",
    }),
  }),
);

export type ReviewCollection = typeof reviewCollections.$inferSelect;
export type ReviewCollectionMember =
  typeof reviewCollectionMembers.$inferSelect;

export const agents = pgTable("agents", {
  id: uuid("id").primaryKey(),
  ownerKey: text("owner_key").notNull().default("local"),
  templateId: text("template_id").notNull().unique(),
  name: text("name").notNull(),
  role: text("role").notNull(),
  purpose: text("purpose").notNull(),
  instructions: text("instructions").notNull().default(""),
  specialties: text("specialties").array().notNull().default([]),
  defaultHarnessId: text("default_harness_id").notNull().default("opencode-go"),
  enabled: boolean("enabled").notNull().default(false),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

export const assistantRequests = pgTable(
  "assistant_requests",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    requestId: uuid("request_id").notNull().unique(),
    kind: text("kind").notNull().default("guide"),
    question: text("question").notNull(),
    scope: jsonb("scope")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    fingerprint: text("fingerprint").notNull(),
    destination: text("destination").notNull().default("mock"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("assistant_requests_owner_id_key").on(table.ownerKey, table.id),
  ],
);

export const agentGrants = pgTable(
  "agent_grants",
  {
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    capabilityId: text("capability_id").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.capabilityId] })],
);

const runTimestamp = (name: string) => timestamp(name, { withTimezone: true });

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").primaryKey(),
    ownerKey: text("owner_key").notNull().default("local"),
    questId: uuid("quest_id").references(() => quests.id, {
      onDelete: "cascade",
    }),
    runKind: text("run_kind").notNull().default("quest"),
    contentItemId: uuid("content_item_id").references(() => contentItems.id, {
      onDelete: "cascade",
    }),
    assistantRequestId: uuid("assistant_request_id"),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id),
    requestId: uuid("request_id").notNull().unique(),
    previousRunId: uuid("previous_run_id"),
    scenario: text("scenario").notNull(),
    adapterId: text("adapter_id").notNull().default("mock"),
    nativeSessionId: text("native_session_id"),
    model: text("model"),
    harnessVersion: text("harness_version"),
    startedAt: runTimestamp("started_at"),
    finishedAt: runTimestamp("finished_at"),
    cancellationRequestedAt: runTimestamp("cancellation_requested_at"),
    cleanupPending: boolean("cleanup_pending").notNull().default(false),
    executionKey: uuid("execution_key"),
    status: text("status").notNull(),
    reviewState: text("review_state"),
    scope: jsonb("scope")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    nextStep: integer("next_step").notNull().default(0),
    nextStepAt: runTimestamp("next_step_at").notNull().defaultNow(),
    version: integer("version").notNull().default(1),
    errorMessage: text("error_message"),
    createdAt: runTimestamp("created_at").notNull().defaultNow(),
    updatedAt: runTimestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "agent_runs_assistant_owner_fk",
      columns: [table.ownerKey, table.assistantRequestId],
      foreignColumns: [assistantRequests.ownerKey, assistantRequests.id],
    }).onDelete("cascade"),
  ],
);

export const librarySuggestions = pgTable("library_suggestions", {
  id: uuid("id").primaryKey(),
  ownerKey: text("owner_key").notNull().default("local"),
  contentItemId: uuid("content_item_id")
    .notNull()
    .references(() => contentItems.id, { onDelete: "cascade" }),
  runId: uuid("run_id")
    .notNull()
    .unique()
    .references(() => agentRuns.id, { onDelete: "cascade" }),
  itemVersion: integer("item_version").notNull(),
  status: text("status").notNull().default("pending"),
  body: text("body"),
  suggestionJson: jsonb("suggestion_json").$type<Record<
    string,
    unknown
  > | null>(),
  version: integer("version").notNull().default(1),
  projectCandidates: jsonb("project_candidates")
    .$type<Array<{ id: string; name: string; state: string }>>()
    .notNull()
    .default([]),
  model: text("model"),
  generatedAt: timestamp("generated_at", { withTimezone: true }),
  createdAt: runTimestamp("created_at").notNull().defaultNow(),
  updatedAt: runTimestamp("updated_at").notNull().defaultNow(),
});

export const runEvents = pgTable("run_events", {
  id: uuid("id").primaryKey(),
  runId: uuid("run_id")
    .notNull()
    .references(() => agentRuns.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  type: text("type").notNull(),
  payload: jsonb("payload")
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  requestId: uuid("request_id").unique(),
  createdAt: runTimestamp("created_at").notNull().defaultNow(),
});

export const runArtifacts = pgTable("run_artifacts", {
  id: uuid("id").primaryKey(),
  runId: uuid("run_id")
    .notNull()
    .unique()
    .references(() => agentRuns.id, { onDelete: "cascade" }),
  body: text("body").notNull(),
  checksum: text("checksum").notNull(),
  createdAt: runTimestamp("created_at").notNull().defaultNow(),
});

export const runApprovals = pgTable("run_approvals", {
  id: uuid("id").primaryKey(),
  runId: uuid("run_id")
    .notNull()
    .unique()
    .references(() => agentRuns.id, { onDelete: "cascade" }),
  action: text("action").notNull(),
  target: text("target").notNull(),
  status: text("status").notNull(),
  createdAt: runTimestamp("created_at").notNull().defaultNow(),
  decidedAt: runTimestamp("decided_at"),
});

export const workerHeartbeat = pgTable("worker_heartbeat", {
  id: integer("id").primaryKey(),
  checkedAt: runTimestamp("checked_at").notNull().defaultNow(),
  workerId: text("worker_id").notNull().default("simulation-worker"),
  status: text("status").notNull().default("idle"),
  harnesses: jsonb("harnesses").notNull().default([]),
});

export const workstationRunners = pgTable("workstation_runners", {
  id: uuid("id").primaryKey(),
  runnerId: text("runner_id").notNull().unique(),
  name: text("name").notNull(),
  protocolVersion: text("protocol_version").notNull(),
  adapters: jsonb("adapters").$type<unknown[]>().notNull().default([]),
  status: text("status").notNull().default("offline"),
  lastSeenAt: runTimestamp("last_seen_at"),
  createdAt: runTimestamp("created_at").notNull().defaultNow(),
  updatedAt: runTimestamp("updated_at").notNull().defaultNow(),
});

export const workstationRequests = pgTable("workstation_requests", {
  id: uuid("id").primaryKey(),
  requestId: uuid("request_id").notNull().unique(),
  runId: uuid("run_id").notNull().unique(),
  executionKey: uuid("execution_key").notNull(),
  runnerId: text("runner_id").notNull(),
  adapterId: text("adapter_id").notNull(),
  model: text("model").notNull(),
  runtimeVersion: text("runtime_version").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  state: text("state").notNull().default("queued"),
  leaseToken: text("lease_token"),
  leaseExpiresAt: runTimestamp("lease_expires_at"),
  nativeSessionId: text("native_session_id"),
  result: jsonb("result").$type<Record<string, unknown>>(),
  finishedAt: runTimestamp("finished_at"),
  createdAt: runTimestamp("created_at").notNull().defaultNow(),
  updatedAt: runTimestamp("updated_at").notNull().defaultNow(),
});

export const workstationEvents = pgTable("workstation_events", {
  id: uuid("id").primaryKey(),
  requestId: uuid("request_id").notNull(),
  sequence: integer("sequence").notNull(),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload")
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  nativeSessionId: text("native_session_id"),
  createdAt: runTimestamp("created_at").notNull().defaultNow(),
});
