import { parseCivilDate } from "../../lib/weekly-shortlist";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ScreenHeading } from "../../components/screens";
import { RunsHistory } from "../../components/runs-history";
import { RunsRefresh } from "../../components/runs-refresh";
import { getRunHistory, type RunHistoryLane } from "../../lib/db/run-history";
import type { RunStatus } from "../../lib/runs";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Runs" };

const statuses = new Set<RunStatus>([
  "queued",
  "running",
  "awaiting_approval",
  "completed",
  "failed",
  "cancelled",
  "blocked",
]);

export default async function RunsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const value = (key: string) => {
    const value = params[key];
    return Array.isArray(value) ? value[0] : value;
  };
  const lane: RunHistoryLane =
    value("lane") === "history" ? "history" : "review";
  const status = value("status");
  const validStatus =
    status && statuses.has(status as RunStatus)
      ? (status as RunStatus)
      : undefined;
  let data;
  try {
    data = await getRunHistory({
      lane,
      query: value("q")?.trim(),
      from: parseCivilDate(value("from")) ?? undefined,
      to: parseCivilDate(value("to")) ?? undefined,
      agentId: value("agentId"),
      harnessId: value("harnessId"),
      status:
        lane === "history" || validStatus === "completed"
          ? validStatus
          : undefined,
      page: Number(value("page")) || 1,
    });
  } catch {
    return (
      <section className="library-detail">
        <Link className="back-link" href="/">
          ← Back to Hideout
        </Link>
        <h1>Runs unavailable</h1>
        <p>Reload when the local workspace database is ready.</p>
      </section>
    );
  }
  if (lane === "review" && value("next") === "1") {
    const queue = new URLSearchParams({ lane: "review" });
    for (const key of [
      "agentId",
      "harnessId",
      "from",
      "to",
      "q",
      "page",
      "status",
    ]) {
      const filter = value(key);
      if (filter) queue.set(key, filter);
    }
    if (data.records[0])
      redirect(
        "/runs/" +
          data.records[0].id +
          "?" +
          new URLSearchParams({ list: queue.toString() }),
      );
    if (data.total > 0 && data.page > 1) {
      queue.set("page", "1");
      queue.set("next", "1");
      redirect("/runs?" + queue);
    }
  }
  return (
    <section className="runs-page" aria-labelledby="runs-title">
      <RunsRefresh />
      <ScreenHeading
        titleId="runs-title"
        eyebrow="Work log"
        title="Runs"
        description="Review companion attempts, revisions, and outcomes in one place."
      />
      <RunsHistory data={data} />
    </section>
  );
}
