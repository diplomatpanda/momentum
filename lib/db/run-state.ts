import { getDb } from "./client";

type Tx = ReturnType<typeof getDb>["sql"];

/** Canonical definition of an unresolved run across workspace mutations. */
export function openRunPredicate(sql: Tx, alias?: "r" | "r_latest") {
  const prefix = alias ? sql.unsafe(`${alias}.`) : sql``;
  return sql`(
    ${prefix}status IN ('queued','running','awaiting_approval')
    OR (${prefix}status='completed' AND ${prefix}review_state='pending')
    OR ${prefix}cleanup_pending
  )`;
}
