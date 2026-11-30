"use client";

import Link from "next/link";
import { useState } from "react";

type Candidate = {
  id: string;
  title: string;
  status: string;
  folder?: string;
  heading?: string;
  excerpt?: string;
};

export function NoteRelationActions({
  relationId,
  version,
  status,
  candidates,
  nextId,
  sourceExcerpt,
}: {
  relationId: string;
  version: number;
  status: "resolved" | "ambiguous" | "unresolved";
  candidates: Candidate[];
  nextId?: string;
  sourceExcerpt: string;
}) {
  const [currentVersion, setCurrentVersion] = useState(version);
  const [currentStatus, setCurrentStatus] = useState(status);
  const [compare, setCompare] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function update(action: "resolve" | "restore", targetItemId?: string) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(
        "/api/library/relations/" + encodeURIComponent(relationId),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            version: currentVersion,
            ...(targetItemId ? { targetItemId } : {}),
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as {
        relation?: { version: number; targetStatus: typeof status };
        error?: string;
      } | null;
      if (!response.ok || !body?.relation)
        throw new Error(body?.error ?? "The note link could not be updated.");
      setCurrentVersion(body.relation.version);
      setCurrentStatus(body.relation.targetStatus);
      setMessage(
        action === "resolve"
          ? "Canonical target saved."
          : "Resolution undone. Choose a target when ready.",
      );
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "The note link could not be updated.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="note-context-actions">
      {currentStatus === "resolved" ? (
        <>
          <button
            className="secondary-button"
            type="button"
            disabled={busy}
            onClick={() => void update("restore")}
          >
            {busy ? "Saving…" : "Undo resolution"}
          </button>
          {nextId && (
            <Link href={"/library/relations/" + nextId}>
              Next unresolved link in this source note
            </Link>
          )}
        </>
      ) : candidates.length ? (
        <div className="note-context-resolve-list">
          <span className="form-note">Choose a canonical target</span>
          {candidates.map((candidate) => (
            <div className="note-context-candidate" key={candidate.id}>
              <Link href={"/library/" + candidate.id}>{candidate.title}</Link>
              <span>
                {[candidate.folder, candidate.heading, candidate.status]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              <label>
                <input
                  type="checkbox"
                  checked={compare.includes(candidate.id)}
                  disabled={
                    compare.length >= 2 && !compare.includes(candidate.id)
                  }
                  onChange={(e) =>
                    setCompare((current) =>
                      e.target.checked
                        ? [...current, candidate.id]
                        : current.filter((id) => id !== candidate.id),
                    )
                  }
                />
                Compare {candidate.title}
              </label>
              <button
                className="secondary-button"
                type="button"
                disabled={busy}
                onClick={() => void update("resolve", candidate.id)}
              >
                Resolve here
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {currentStatus !== "resolved" && compare.length > 0 && (
        <section
          className="note-evidence-comparison"
          aria-label="Compare source and candidates"
        >
          <article>
            <h2>Source passage</h2>
            <pre>{sourceExcerpt}</pre>
          </article>
          {candidates
            .filter((c) => compare.includes(c.id))
            .map((c) => (
              <article key={c.id}>
                <h2>{c.title}</h2>
                <p>
                  {[c.folder, c.heading, c.status].filter(Boolean).join(" · ")}
                </p>
                <pre>{c.excerpt || "No saved text."}</pre>
              </article>
            ))}
        </section>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
