import Link from "next/link";
import { type ReactNode } from "react";
import type { RunProvenance } from "../lib/run-provenance";

function citationText(
  body: string,
  provenance: RunProvenance | null,
  id: string,
) {
  const content: ReactNode[] = [];
  let end = 0;
  for (const citation of provenance?.citations ?? []) {
    content.push(body.slice(end, citation.offset));
    content.push(
      <a key={citation.offset} href={`#${id}-source-${citation.sourceIndex}`}>
        {citation.marker}
      </a>,
    );
    end = citation.offset + citation.marker.length;
  }
  content.push(body.slice(end));
  return content;
}

export function RunArtifact({
  body,
  checksum,
  provenance,
  id,
}: {
  body: string;
  checksum: string;
  provenance: RunProvenance | null;
  id: string;
}) {
  return (
    <>
      <pre className="simulation-artifact">
        {citationText(body, provenance, id)}
      </pre>
      {checksum && <p className="simulation-muted">Checksum · {checksum}</p>}
      {!!provenance?.sources.length && (
        <div
          className="simulation-context-preview"
          aria-label="Supplied Library sources"
        >
          <strong>Supplied Library sources</strong>
          <p className="simulation-muted">
            Citations identify the material supplied to this attempt. Review the
            draft’s claims against the saved text.
          </p>
          {provenance.sources.map((source) => (
            <div
              id={`${id}-source-${source.index}`}
              key={source.index}
              tabIndex={-1}
            >
              <strong>
                Source {source.index} · {source.title} · v{source.version}
              </strong>
              <pre>{source.body}</pre>
              <Link href={`/library/${encodeURIComponent(source.id)}`}>
                Open current Library item
              </Link>
            </div>
          ))}
        </div>
      )}
      {!!provenance?.unknownMarkers.length && (
        <p className="simulation-notice">
          Unrecognized citations · {provenance.unknownMarkers.join(", ")}
        </p>
      )}
    </>
  );
}
