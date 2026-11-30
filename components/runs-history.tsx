import Link from "next/link";
import { runStatusLabel } from "../lib/runs";
import type { RunHistoryRecord, RunHistoryResult } from "../lib/db/run-history";

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function laneHref(data: RunHistoryResult, lane: "review" | "history") {
  const params = new URLSearchParams();
  params.set("lane", lane);
  if (data.filters.query) params.set("q", data.filters.query);
  if (data.filters.from) params.set("from", data.filters.from);
  if (data.filters.to) params.set("to", data.filters.to);
  if (data.filters.agentId) params.set("agentId", data.filters.agentId);
  if (data.filters.harnessId) params.set("harnessId", data.filters.harnessId);
  if (data.filters.status && lane === "history")
    params.set("status", data.filters.status);
  return `/runs?${params}`;
}

function pageHref(data: RunHistoryResult, page: number) {
  const query = laneHref(data, data.lane).split("?")[1];
  const params = new URLSearchParams(query);
  params.set("page", String(page));
  return `/runs?${params}`;
}

function removeFilterHref(
  data: RunHistoryResult,
  key: "agentId" | "harnessId" | "status",
) {
  const params = new URLSearchParams(laneHref(data, data.lane).split("?")[1]);
  params.delete(key);
  return `/runs?${params}`;
}

export function RunsHistory({ data }: { data: RunHistoryResult }) {
  return (
    <div className="runs-history">
      <nav className="runs-lanes" aria-label="Run views">
        <Link
          className={`runs-lane ${data.lane === "review" ? "active" : ""}`}
          href={laneHref(data, "review")}
          aria-current={data.lane === "review" ? "page" : undefined}
          aria-describedby="runs-review-count"
        >
          Needs review{" "}
          <span id="runs-review-count" aria-hidden="true">
            ({data.laneCounts.review})
          </span>
        </Link>
        <Link
          className={`runs-lane ${data.lane === "history" ? "active" : ""}`}
          href={laneHref(data, "history")}
          aria-current={data.lane === "history" ? "page" : undefined}
          aria-describedby="runs-history-count"
        >
          History{" "}
          <span id="runs-history-count" aria-hidden="true">
            ({data.laneCounts.history})
          </span>
        </Link>
      </nav>
      <details className="runs-filter-panel">
        <summary>
          Filters
          {(data.filters.agentId ||
            data.filters.harnessId ||
            data.filters.status) && (
            <span className="runs-filter-summary-count"> · Active</span>
          )}
        </summary>
        <form className="runs-filters" method="get">
          <input type="hidden" name="lane" value={data.lane} />
          <label>
            Title or goal
            <input type="search" name="q" defaultValue={data.filters.query} />
          </label>
          <label>
            From (UTC)
            <input type="date" name="from" defaultValue={data.filters.from} />
          </label>
          <label>
            Through (UTC)
            <input type="date" name="to" defaultValue={data.filters.to} />
          </label>
          <label>
            Companion
            <select name="agentId" defaultValue={data.filters.agentId ?? ""}>
              <option value="">All companions</option>
              {data.agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Harness
            <select
              name="harnessId"
              defaultValue={data.filters.harnessId ?? ""}
            >
              <option value="">All harnesses</option>
              {data.harnesses.map((harness) => (
                <option key={harness.id} value={harness.id}>
                  {harness.name}
                </option>
              ))}
            </select>
          </label>
          {data.lane === "history" && (
            <label>
              Status
              <select name="status" defaultValue={data.filters.status ?? ""}>
                <option value="">All statuses</option>
                <option value="queued">Queued</option>
                <option value="running">Running</option>
                <option value="awaiting_approval">Awaiting approval</option>
                <option value="completed">Completed awaiting review</option>
                <option value="blocked">Blocked</option>
                <option value="failed">Failed</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </label>
          )}
          <button type="submit" className="secondary-button">
            Apply filters
          </button>
        </form>
      </details>
      {(data.filters.agentId ||
        data.filters.harnessId ||
        data.filters.status) && (
        <div className="runs-filter-chips" aria-label="Active filters">
          {data.filters.agentId && (
            <Link
              href={removeFilterHref(data, "agentId")}
              className="runs-filter-chip"
              aria-label="Remove companion filter"
            >
              Companion:{" "}
              {data.agents.find((agent) => agent.id === data.filters.agentId)
                ?.name ?? data.filters.agentId}{" "}
              ×
            </Link>
          )}
          {data.filters.harnessId && (
            <Link
              href={removeFilterHref(data, "harnessId")}
              className="runs-filter-chip"
              aria-label="Remove harness filter"
            >
              Harness:{" "}
              {data.harnesses.find(
                (harness) => harness.id === data.filters.harnessId,
              )?.name ?? data.filters.harnessId}{" "}
              ×
            </Link>
          )}
          {data.filters.status && (
            <Link
              href={removeFilterHref(data, "status")}
              className="runs-filter-chip"
              aria-label="Remove status filter"
            >
              Status:{" "}
              {runStatusLabel(
                data.filters.status as Parameters<typeof runStatusLabel>[0],
              )}{" "}
              ×
            </Link>
          )}
        </div>
      )}
      <p className="runs-count" role="status">
        {data.total} {data.total === 1 ? "run" : "runs"}{" "}
        {data.page > 1 ? ` · Page ${data.page}` : ""}
      </p>
      {data.total === 0 ? (
        <div className="empty-note" role="status">
          <strong>
            {data.lane === "review"
              ? "No runs need review"
              : "No matching run history"}
          </strong>
          <span>
            {data.lane === "review"
              ? "Completed companion results will appear here."
              : "Try a different companion, harness, or status filter."}
          </span>
        </div>
      ) : (
        <RunRecords
          observedAt={data.observedAt}
          records={data.records}
          lane={data.lane}
          returnQuery={pageHref(data, data.page).split("?")[1]}
        />
      )}
      {data.page * data.pageSize < data.total && (
        <Link
          className="secondary-button runs-next"
          href={pageHref(data, data.page + 1)}
        >
          Older runs
        </Link>
      )}
    </div>
  );
}

function RunRecords({
  records,
  lane,
  returnQuery,
  observedAt,
}: {
  observedAt: number;
  returnQuery: string;
  records: RunHistoryRecord[];
  lane: RunHistoryResult["lane"];
}) {
  if (!records.length) {
    return (
      <div className="empty-note" role="status">
        <strong>No matching runs</strong>
        <span>Try a different filter.</span>
      </div>
    );
  }
  const parents = new Map(records.map((run) => [run.id, run.previousRunId]));
  const groups = new Map<string, RunHistoryRecord[]>();
  for (const run of records) {
    let root = run.id;
    const seen = new Set<string>();
    while (parents.get(root) && !seen.has(root)) {
      seen.add(root);
      root = parents.get(root)!;
    }
    const members = groups.get(root) ?? [];
    members.push(run);
    groups.set(root, members);
  }
  const row = (run: RunHistoryRecord) => (
    <>
      <div className="runs-record-main">
        <span className="eyebrow">
          {run.runKind === "quest"
            ? "Quest run"
            : run.runKind === "library_enrichment"
              ? "Library enrichment"
              : "Movement guide"}
        </span>
        <h2>
          <Link href={run.targetHref}>{run.targetTitle}</Link>
        </h2>
        <p>{run.goal}</p>
        <div className="runs-record-meta">
          <span>{run.agentName}</span>
          <span>
            {run.harnessName}
            {run.model ? ` · ${run.model}` : ""}
          </span>
          {run.finishedAt && run.startedAt && (
            <span>
              Execution{" "}
              {Math.max(
                0,
                Math.round(
                  (Date.parse(run.finishedAt) - Date.parse(run.startedAt)) /
                    1000,
                ),
              )}
              s
            </span>
          )}
          {run.finishedAt && run.reviewState === "pending" && (
            <span>
              Waiting for review{" "}
              {Math.max(
                0,
                Math.floor((observedAt - Date.parse(run.finishedAt)) / 60000),
              )}{" "}
              min
            </span>
          )}
          <time dateTime={run.createdAt}>{formatDate(run.createdAt)}</time>
        </div>
      </div>
      <div className="runs-record-state">
        <span
          className={`status-pill status-${run.status === "failed" || run.status === "blocked" ? "red" : run.reviewState === "accepted" ? "green" : "purple"}`}
        >
          {runStatusLabel(run.status, run.reviewState)}
        </span>
        <Link
          className="secondary-button"
          href={`/runs/${run.id}?list=${encodeURIComponent(returnQuery)}`}
        >
          {lane === "review"
            ? "Review result"
            : run.status === "failed" || run.status === "blocked"
              ? "View failure"
              : "Open run"}
        </Link>
        {run.previousRunId && (
          <Link
            className="runs-revision"
            href={`/runs/${run.previousRunId}?list=${encodeURIComponent(returnQuery)}`}
          >
            Previous attempt
          </Link>
        )}
      </div>
    </>
  );
  return (
    <ul className="runs-record-list" aria-label="Runs">
      {[...groups].map(([id, members]) => (
        <li className="runs-record" key={id}>
          {row(members[0])}
          {members.length > 1 && (
            <details>
              <summary>Earlier attempts ({members.length - 1})</summary>
              <ul>
                {members.slice(1).map((run) => (
                  <li key={run.id}>{row(run)}</li>
                ))}
              </ul>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}
