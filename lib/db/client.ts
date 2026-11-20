import "server-only";
import postgres from "postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "./schema";

let cached:
  { sql: postgres.Sql; db: PostgresJsDatabase<typeof schema> } | undefined;

function databaseUrl() {
  return process.env.DATABASE_URL?.trim() || "";
}

export function getDb() {
  const url = databaseUrl();
  if (!url) throw new Error("DATABASE_URL is not configured");
  if (!cached) {
    const sql = postgres(url, {
      max: 5,
      idle_timeout: 20,
      connect_timeout: 5,
      prepare: false,
    });
    cached = { sql, db: drizzle(sql, { schema }) };
  }
  return cached;
}
