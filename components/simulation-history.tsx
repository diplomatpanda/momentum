import Link from "next/link";
import { type RunSummary, runStatusLabel } from "../lib/runs";

function formatRunDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(value));
}

export function SimulationHistory({ runs }: { runs: readonly RunSummary[] }) {
  if (!runs.length) return <p className="muted">No runs yet.</p>;
  return (
    <ul className="simulation-history" aria-label="Run history">
      {runs.map((run) => (
        <li key={run.id}>
          <Link href={`/runs/${run.id}`}>
            <strong>{run.questTitle || "Untitled task"}</strong>
            <span>
              <time dateTime={run.createdAt}>
                {formatRunDate(run.createdAt)}
              </time>{" "}
              · {run.agentName} ·{" "}
              {run.harnessName ??
                (run.simulated ? "Local simulation" : "Harness")}
              {" · "}
              {runStatusLabel(run.status, run.reviewState)}
            </span>
            <small>{run.goal}</small>
            {run.error && <small>{run.error}</small>}
          </Link>
        </li>
      ))}
    </ul>
  );
}
