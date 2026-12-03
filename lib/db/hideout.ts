import { getDb } from "./client";
import { selectDiscoverItem } from "./discover";
import { loadNext } from "./hideout-selection";

export async function getCurrentDiscoverItem(
  projectId?: string | null,
  areaId?: string | null,
  options: { excludeScratch?: boolean } = {},
) {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    if (projectId !== undefined || areaId !== undefined)
      return selectDiscoverItem(tx, projectId ?? null, areaId ?? null, options);
    const next = await loadNext(tx);
    return selectDiscoverItem(tx, next?.projectId ?? null, null, options);
  });
}
