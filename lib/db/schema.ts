import {
  pgTable,
  text,
  timestamp,
  uuid,
  integer,
  index,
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
