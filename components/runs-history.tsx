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

export function RunsHistory({ data }: { data: RunHistoryResult }) {
  return (
    <div className="runs-history">
      <nav className="runs-lanes" aria-label="Run views">
        <Link
          className={`runs-lane ${data.lane === "review" ? "active" : ""}`}
          href={laneHref(data, "review")}
          aria-current={data.lane === "review" ? "page" : undefined}
        >
          Needs review
        </Link>
        <Link
          className={`runs-lane ${data.lane === "history" ? "active" : ""}`}
          href={laneHref(data, "history")}
          aria-current={data.lane === "history" ? "page" : undefined}
        >
          History
        </Link>
      </nav>
      <form className="runs-filters" method="get">
        <input type="hidden" name="lane" value={data.lane} />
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
          <select name="harnessId" defaultValue={data.filters.harnessId ?? ""}>
            <option value="">All harnesses</option>
            {data.harnesses.map((harness) => (
              <option key={harness.id} value={harness.id}>
                {harness.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Status
          <select name="status" defaultValue={data.filters.status ?? ""}>
            <option value="">All statuses</option>
            {data.lane === "review" ? (
              <option value="completed">Pending review</option>
            ) : (
              <>
                <option value="queued">Queued</option>
                <option value="running">Running</option>
                <option value="awaiting_approval">Awaiting approval</option>
                <option value="completed">Completed awaiting review</option>
                <option value="blocked">Blocked</option>
                <option value="failed">Failed</option>
                <option value="cancelled">Cancelled</option>
              </>
            )}
          </select>
        </label>
        <button type="submit" className="secondary-button">
          Apply filters
        </button>
      </form>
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
        <RunRecords records={data.records} />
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

function RunRecords({ records }: { records: RunHistoryRecord[] }) {
  if (!records.length) {
    return (
      <div className="empty-note" role="status">
        <strong>No matching runs</strong>
        <span>Try a different filter.</span>
      </div>
    );
  }
  return (
    <ul className="runs-record-list" aria-label="Runs">
      {records.map((run) => (
        <li className="runs-record" key={run.id}>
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
              <time dateTime={run.createdAt}>{formatDate(run.createdAt)}</time>
            </div>
          </div>
          <div className="runs-record-state">
            <span
              className={`status-pill status-${run.status === "failed" || run.status === "blocked" ? "red" : run.reviewState === "accepted" ? "green" : "purple"}`}
            >
              {runStatusLabel(run.status, run.reviewState)}
            </span>
            <Link className="secondary-button" href={`/runs/${run.id}`}>
              Open run
            </Link>
            {run.previousRunId && (
              <Link
                className="runs-revision"
                href={`/runs/${run.previousRunId}`}
              >
                Previous attempt
              </Link>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
