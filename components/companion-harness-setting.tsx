"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { AgentProfile } from "../lib/crew";
import { getHarnessName } from "../lib/harness";

export function CompanionHarnessSetting({
  agent,
  choices,
}: {
  agent: AgentProfile;
  choices: { id: string; name: string; available: boolean }[];
}) {
  const router = useRouter();
  const [saved, setSaved] = useState(agent);
  const [selected, setSelected] = useState(agent.defaultHarnessId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || selected === saved.defaultHarnessId) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(`/api/crew/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          version: saved.version,
          defaultHarnessId: selected,
        }),
      });
      const payload = (await response.json()) as {
        agent?: AgentProfile;
        error?: string;
      };
      if (payload.agent) setSaved(payload.agent);
      if (!response.ok || !payload.agent)
        throw new Error(payload.error ?? "Could not save the default harness.");
      setSelected(payload.agent.defaultHarnessId);
      setMessage("Default harness saved.");
      router.refresh();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not save the default harness.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="simulation-form crew-harness-setting" onSubmit={save}>
      <label className="simulation-field">
        Default harness
        <select
          value={selected}
          aria-describedby="companion-harness-status"
          disabled={busy}
          onChange={(event) => {
            setSelected(event.target.value);
            setError("");
            setMessage("");
          }}
        >
          {!choices.some(({ id }) => id === saved.defaultHarnessId) && (
            <option value={saved.defaultHarnessId}>
              {getHarnessName(saved.defaultHarnessId)}
            </option>
          )}
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.name}
              {choice.available ? "" : " (unavailable)"}
            </option>
          ))}
        </select>
      </label>
      <p id="companion-harness-status">{saved.defaultHarnessReason}</p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <div className="simulation-actions">
        <button
          className="secondary-button"
          type="submit"
          disabled={busy || selected === saved.defaultHarnessId}
        >
          {busy ? "Saving…" : "Save harness"}
        </button>
      </div>
    </form>
  );
}
