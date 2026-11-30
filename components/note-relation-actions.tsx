"use client";

import Link from "next/link";
import { useState } from "react";

type Candidate = { id: string; title: string; status: string };

export function NoteRelationActions({
  relationId,
  version,
  status,
  candidates,
}: {
  relationId: string;
  version: number;
  status: "resolved" | "ambiguous" | "unresolved";
  candidates: Candidate[];
}) {
  const [currentVersion, setCurrentVersion] = useState(version);
  const [currentStatus, setCurrentStatus] = useState(status);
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
        <button
          className="secondary-button"
          type="button"
          disabled={busy}
          onClick={() => void update("restore")}
        >
          {busy ? "Saving…" : "Undo resolution"}
        </button>
      ) : candidates.length ? (
        <div className="note-context-resolve-list">
          <span className="form-note">Choose a canonical target</span>
          {candidates.map((candidate) => (
            <div className="note-context-candidate" key={candidate.id}>
              <Link href={"/library/" + candidate.id}>{candidate.title}</Link>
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
      {message && <p role="status">{message}</p>}
    </div>
  );
}
