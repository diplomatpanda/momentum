"use client";

import { useState } from "react";
import { normalizeTags } from "../lib/tags";

export function MemoryDateRepair({
  id,
  version,
  title,
  body,
  context,
  tags,
}: {
  id: string;
  version: number;
  title: string;
  body: string;
  context: string | null;
  tags: string[];
}) {
  const [date, setDate] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const nextTags = normalizeTags([
    ...tags.filter((tag) => !tag.startsWith("memory/date/")),
    ...(date ? [`memory/date/${date}`] : []),
  ]);

  async function repair() {
    if (!confirmed || !date || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/library/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          version,
          title,
          body,
          context,
          tags: nextTags,
        }),
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Date repair failed.");
      setMessage("Date repaired on the canonical note. Reloading…");
      window.location.reload();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Date repair failed.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="memory-date-repair">
      <summary>Repair canonical date</summary>
      <p className="form-note">
        This previews a tag-only change to the original Library note. Existing
        memory/date tags will be replaced after confirmation.
      </p>
      <label>
        Canonical memory date
        <input
          type="date"
          value={date}
          onChange={(event) => {
            setDate(event.target.value);
            setConfirmed(false);
          }}
        />
      </label>
      <div className="memory-date-repair-preview" aria-live="polite">
        <strong>Preview</strong>
        <span>Note: {title}</span>
        <span>
          New date tag: {date ? `memory/date/${date}` : "Choose a date"}
        </span>
        <span>Tags: {nextTags.join(", ") || "none"}</span>
      </div>
      <label className="library-filter-check">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
          disabled={!date || busy}
        />
        I reviewed this canonical note change.
      </label>
      <button
        type="button"
        className="secondary-button"
        disabled={!date || !confirmed || busy}
        onClick={() => void repair()}
      >
        {busy ? "Repairing…" : "Apply date repair"}
      </button>
      {message && <span role="status">{message}</span>}
    </details>
  );
}
