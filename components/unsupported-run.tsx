"use client";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { getRetainedRunMetadata } from "../lib/db/enrichment-runs";

export function UnsupportedRun({
  runId,
  metadata,
}: {
  runId: string;
  metadata?: Awaited<ReturnType<typeof getRetainedRunMetadata>>;
}) {
  const router = useRouter();
  const [notice, setNotice] = useState("");
  return (
    <section className="library-detail" aria-labelledby="unsupported-run-title">
      <h1 id="unsupported-run-title">Run retained from a newer release</h1>
      <p>Open this run on a compatible release to continue it.</p>
      {metadata && (
        <>
          <p>
            {metadata.kind} · {metadata.status}
            {metadata.createdAt && (
              <>
                {" "}
                ·{" "}
                <time dateTime={metadata.createdAt}>
                  {new Date(metadata.createdAt).toLocaleString()}
                </time>
              </>
            )}
          </p>
          {metadata.origin && (
            <Link href={metadata.origin}>Open originating item</Link>
          )}
        </>
      )}
      <details>
        <summary>Read-only metadata</summary>
        <pre>{JSON.stringify({ id: runId, ...metadata }, null, 2)}</pre>
      </details>
      <p>
        Support reference · <code>{runId}</code>
      </p>
      <button
        type="button"
        className="secondary-button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(runId);
            setNotice("Support reference copied.");
          } catch {
            setNotice("Select the support reference above to copy it.");
          }
        }}
      >
        Copy reference
      </button>
      <button
        type="button"
        className="secondary-button"
        onClick={() => router.refresh()}
      >
        Check again
      </button>
      <span role="status">{notice}</span>
    </section>
  );
}
