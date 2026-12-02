import { notFound, redirect } from "next/navigation";
import { parseCivilDate } from "../../lib/weekly-shortlist";
import { getRunHistory } from "../../lib/db/run-history";
import type { RunStatus } from "../../lib/runs";

export const dynamic = "force-dynamic";

const statuses = new Set<RunStatus>([
  "queued",
  "running",
  "awaiting_approval",
  "completed",
  "failed",
  "cancelled",
  "blocked",
]);

/** Keep the next-draft shortcut, but do not render a general Runs page. */
export default async function RunsShortcut({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const value = (key: string) => {
    const entry = params[key];
    return Array.isArray(entry) ? entry[0] : entry;
  };

  if (value("lane") !== "review" || value("next") !== "1") notFound();

  const status = value("status");
  const validStatus =
    status && statuses.has(status as RunStatus)
      ? (status as RunStatus)
      : undefined;
  const queue = new URLSearchParams({ lane: "review" });
  for (const key of ["agentId", "harnessId", "from", "to", "q", "page"]) {
    const filter = value(key);
    if (filter) queue.set(key, filter);
  }
  if (validStatus) queue.set("status", validStatus);

  let data: Awaited<ReturnType<typeof getRunHistory>>;
  try {
    data = await getRunHistory({
      lane: "review",
      query: value("q")?.trim(),
      from: parseCivilDate(value("from")) ?? undefined,
      to: parseCivilDate(value("to")) ?? undefined,
      agentId: value("agentId"),
      harnessId: value("harnessId"),
      status: validStatus === "completed" ? validStatus : undefined,
      page: Number(value("page")) || 1,
    });
  } catch {
    redirect("/tasks");
  }

  const run = data.records[0];
  if (run) {
    redirect(
      "/runs/" + run.id + "?" + new URLSearchParams({ list: queue.toString() }),
    );
  }
  if (data.total > 0 && data.page > 1) {
    queue.set("page", "1");
    queue.set("next", "1");
    redirect("/runs?" + queue);
  }

  redirect("/tasks");
}
