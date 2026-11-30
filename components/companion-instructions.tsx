"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { AgentProfile } from "../lib/crew";

export function CompanionInstructions({ agent }: { agent: AgentProfile }) {
  const router = useRouter();
  const [saved, setSaved] = useState(agent);
  const [draftVersion, setDraftVersion] = useState(agent.version);
  const [draft, setDraft] = useState(agent.instructions);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const instructions = draft.trim();
    if (busy || !instructions || instructions === saved.instructions) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/crew/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          version: draftVersion,
          instructions,
        }),
      });
      const payload = (await response.json()) as {
        agent?: AgentProfile;
        error?: string;
      };
      if (payload.agent) setSaved(payload.agent);
      if (response.status === 409 && payload.agent) {
        setDraftVersion(payload.agent.version);
        setError(
          "This companion changed elsewhere. Review the saved instructions above before retrying.",
        );
        return;
      }
      if (!response.ok || !payload.agent)
        throw new Error(payload.error ?? "Could not save instructions.");
      setDraft(payload.agent.instructions);
      setEditing(false);
      setMessage("Instructions saved.");
      router.refresh();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not save instructions.",
      );
    } finally {
      setBusy(false);
    }
  }

  const current = agent.version > saved.version ? agent : saved;

  return (
    <>
      <details className="crew-instructions">
        <summary>Instructions</summary>
        <p className="crew-instructions-copy">{current.instructions}</p>
        <p className="form-note">
          These instructions are used for future assignments.
        </p>
        {agent.templateId !== "movement" &&
          (editing ? (
            <form className="simulation-form" onSubmit={save}>
              <label className="simulation-field">
                Companion instructions
                <textarea
                  rows={7}
                  required
                  maxLength={10000}
                  value={draft}
                  disabled={busy}
                  onChange={(event) => setDraft(event.target.value)}
                />
              </label>
              {error && <p role="alert">{error}</p>}
              <div className="simulation-actions">
                <button
                  className="secondary-button"
                  type="submit"
                  disabled={
                    busy ||
                    !draft.trim() ||
                    draft.trim() === current.instructions
                  }
                >
                  {busy ? "Saving…" : "Save instructions"}
                </button>
                <button
                  className="secondary-button"
                  type="button"
                  disabled={busy}
                  onClick={() => setEditing(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <button
              className="secondary-button"
              type="button"
              onClick={() => {
                setDraft(current.instructions);
                setDraftVersion(current.version);
                setError("");
                setMessage("");
                setEditing(true);
              }}
            >
              Edit instructions
            </button>
          ))}
      </details>
      {message && <p role="status">{message}</p>}
    </>
  );
}
