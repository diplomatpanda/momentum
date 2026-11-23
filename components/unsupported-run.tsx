import Link from "next/link";

export function UnsupportedRun({ runId }: { runId: string }) {
  return (
    <section className="library-detail" aria-labelledby="unsupported-run-title">
      <Link className="back-link" href="/runs">
        ← All runs
      </Link>
      <h1 id="unsupported-run-title">Run retained from a newer release</h1>
      <p>
        This runtime does not execute this run kind. Its stored history remains
        unchanged; open the newer release to continue it.
      </p>
      <p className="simulation-muted">Run · {runId}</p>
    </section>
  );
}
