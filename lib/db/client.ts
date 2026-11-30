import "server-only";
import * as postgresModule from "postgres";
import type postgresType from "postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "./schema";

// Jiti's legacy interopDefault:false mode can expose the CommonJS postgres
// package through one or two namespace wrappers, while Next exposes its
// default directly. Normalize those shapes at this boundary.
const postgres = (() => {
  const first: unknown = postgresModule;
  if (typeof first === "function") return first as typeof postgresType;
  if (first && typeof first === "object" && "default" in first) {
    const second = (first as { default?: unknown }).default;
    if (typeof second === "function") return second as typeof postgresType;
    if (second && typeof second === "object" && "default" in second) {
      const third = (second as { default?: unknown }).default;
      if (typeof third === "function") return third as typeof postgresType;
    }
  }
  throw new Error(
    "The postgres client module did not expose a callable factory.",
  );
})();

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
