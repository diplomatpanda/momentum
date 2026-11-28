import "server-only";
import * as postgresModule from "postgres";
import type postgresType from "postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "./schema";

// Jiti's legacy interopDefault:false mode exposes the CommonJS postgres
// package as a namespace object, while Next exposes its default directly.
// Normalize both shapes at this boundary so DAL imports remain compatible.
const postgres = ((
  postgresModule as unknown as { default?: typeof postgresType }
).default ?? postgresModule) as typeof postgresType;

let cached:
  { sql: postgresType.Sql; db: PostgresJsDatabase<typeof schema> } | undefined;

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
