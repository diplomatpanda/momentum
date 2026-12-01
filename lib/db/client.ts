import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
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

type Database = NonNullable<typeof cached>;
type SyncContext = {
  database: Database;
  create?: { kind: string; id: string; requestId: string };
};
const syncTransaction = new AsyncLocalStorage<SyncContext>();

/** Keep domain writes, their side effects and the delivery receipt in one transaction. */
export async function withOfflineTransaction<T>(
  create: SyncContext["create"],
  apply: (sql: postgresType.Sql) => Promise<T>,
): Promise<T> {
  const pool = getDb().sql;
  return (await pool.begin(
    "isolation level serializable",
    async (transaction) => {
      // Existing domain functions can open a transaction. A savepoint keeps them
      // on this connection, including functions implemented with Drizzle.
      const sql = new Proxy(transaction, {
        get(target, prop, receiver) {
          if (prop === "options") return pool.options;
          if (prop === "begin")
            return (...args: unknown[]) => {
              const callback = args.at(-1) as (
                tx: postgresType.TransactionSql,
              ) => Promise<unknown>;
              return transaction.savepoint(callback);
            };
          return Reflect.get(target, prop, receiver);
        },
      }) as unknown as postgresType.Sql;
      const database = { sql, db: drizzle(sql, { schema }) };
      return syncTransaction.run({ database, create }, () => apply(sql));
    },
  )) as T;
}

export function newEntityId(kind: string, requestId: string) {
  const create = syncTransaction.getStore()?.create;
  return create?.kind === kind && create.requestId === requestId
    ? create.id
    : crypto.randomUUID();
}

function databaseUrl() {
  return process.env.DATABASE_URL?.trim() || "";
}

export function getDb() {
  const scoped = syncTransaction.getStore();
  if (scoped) return scoped.database;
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
