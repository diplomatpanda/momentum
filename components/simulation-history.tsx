import Link from "next/link";
import { type RunSummary, runStatusLabel } from "../lib/runs";

export function SimulationHistory({ runs }: { runs: readonly RunSummary[] }) {
  if (!runs.length) return <p className="muted">No runs yet.</p>;
  return (
    <ul className="simulation-history" aria-label="Simulated runs">
      {runs.map((run) => (
        <li key={run.id}>
          <Link href={`/runs/${run.id}`}>
            <strong>{run.goal}</strong>
            <span>
              {run.agentName} · {runStatusLabel(run.status, run.reviewState)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
