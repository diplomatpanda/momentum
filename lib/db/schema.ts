import {
  pgTable,
  text,
  timestamp,
  uuid,
  integer,
  index,
  jsonb,
  boolean,
  primaryKey,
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
    userComment: text("user_comment"),
    originalBody: text("original_body"),
    originalUserComment: text("original_user_comment"),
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
    statusUpdatedIdx: index("content_items_status_updated_idx").on(
      table.status,
      table.updatedAt.desc(),
    ),
  }),
);

export type ContentItem = typeof contentItems.$inferSelect;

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
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  version: integer("version").notNull().default(1),
});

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

export const agents = pgTable("agents", {
  id: uuid("id").primaryKey(),
  ownerKey: text("owner_key").notNull().default("local"),
  templateId: text("template_id").notNull().unique(),
  name: text("name").notNull(),
  role: text("role").notNull(),
  purpose: text("purpose").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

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
