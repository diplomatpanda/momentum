"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { AgentProfile } from "../lib/crew";

export function CrewProfileEditor({
  agent,
  assets = [],
}: {
  agent?: AgentProfile;
  assets?: Array<{
    id: string;
    name: string;
    kind: string;
    version: number;
    runtimeKey?: string;
  }>;
}) {
  const router = useRouter();
  const [form, setForm] = useState({
    name: agent?.name ?? "",
    role: agent?.role ?? "",
    purpose: agent?.purpose ?? "",
    instructions: agent?.instructions ?? "",
    specialties: agent?.specialties.join(", ") ?? "",
  });
  const [selected, setSelected] = useState(
    new Set(agent?.assetRefs?.map((asset) => asset.id) ?? []),
  );
  const [upgrades, setUpgrades] = useState(new Set<string>());
  const [message, setMessage] = useState("");
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setMessage("");
    const response = await fetch(
      agent ? `/api/crew/${agent.id}` : "/api/crew",
      {
        method: agent ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          specialties: form.specialties
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean),
          ...(agent
            ? { version: agent.version }
            : { defaultHarnessId: "opencode-go", assetIds: [...selected] }),
        }),
      },
    );
    const body = await response.json();
    setMessage(response.ok ? "Saved." : (body.error ?? "Could not save."));
    if (response.ok && !agent && body.agent?.id)
      router.push(`/crew/${body.agent.id}`);
    else if (response.ok) router.refresh();
  }
  async function savePins() {
    if (!agent) return;
    const response = await fetch(`/api/crew/${agent.id}/assets`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        version: agent.version,
        assetIds: [...selected],
        upgrades: [...upgrades].filter((id) => selected.has(id)),
      }),
    });
    const body = await response.json();
    setMessage(
      response.ok
        ? "Asset pins saved."
        : (body.error ?? "Asset pins could not be saved."),
    );
    if (response.ok) {
      setUpgrades(new Set());
      router.refresh();
    }
  }
  async function toggleArchive() {
    if (!agent) return;
    const response = await fetch(`/api/crew/${agent.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        version: agent.version,
        archived: !agent.archived,
      }),
    });
    const body = await response.json();
    setMessage(
      response.ok
        ? agent.archived
          ? "Profile restored."
          : "Profile archived."
        : (body.error ?? "Profile state could not be saved."),
    );
    if (response.ok) router.refresh();
  }
  async function toggleEnabled() {
    if (!agent) return;
    const response = await fetch(`/api/crew/${agent.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: agent.version, enabled: !agent.enabled }),
    });
    const body = await response.json();
    setMessage(
      response.ok
        ? agent.enabled
          ? "Profile paused."
          : "Profile recruited."
        : (body.error ?? "Profile state could not be saved."),
    );
    if (response.ok) router.refresh();
  }
  return (
    <form className="panel simulation-form" onSubmit={save}>
      <label>
        Name
        <input
          required
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
      </label>
      <label>
        Role
        <input
          required
          value={form.role}
          onChange={(e) => setForm({ ...form, role: e.target.value })}
        />
      </label>
      <label>
        Purpose
        <textarea
          required
          value={form.purpose}
          onChange={(e) => setForm({ ...form, purpose: e.target.value })}
        />
      </label>
      <label>
        Instructions
        <textarea
          required
          value={form.instructions}
          onChange={(e) => setForm({ ...form, instructions: e.target.value })}
        />
      </label>
      <label>
        Specialties <span className="muted">comma-separated</span>
        <input
          value={form.specialties}
          onChange={(e) => setForm({ ...form, specialties: e.target.value })}
        />
      </label>
      {assets.length > 0 && (
        <fieldset>
          <legend>Assets</legend>
          {assets.map((asset) => {
            const pin = agent?.assetRefs?.find(({ id }) => id === asset.id);
            return (
              <div key={asset.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.has(asset.id)}
                    onChange={() =>
                      setSelected((current) => {
                        const next = new Set(current);
                        if (next.has(asset.id)) next.delete(asset.id);
                        else next.add(asset.id);
                        return next;
                      })
                    }
                  />{" "}
                  {asset.name}{" "}
                  <span className="muted">
                    {asset.kind} · v{asset.version}
                    {pin &&
                      pin.version !== asset.version &&
                      ` available · pinned v${pin.version}`}
                  </span>
                </label>
                {pin &&
                  pin.version !== asset.version &&
                  selected.has(asset.id) && (
                    <label>
                      <input
                        type="checkbox"
                        checked={upgrades.has(asset.id)}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setUpgrades((current) => {
                            const next = new Set(current);
                            if (checked) next.add(asset.id);
                            else next.delete(asset.id);
                            return next;
                          });
                        }}
                      />{" "}
                      Update {asset.name} to v{asset.version}
                    </label>
                  )}
              </div>
            );
          })}
        </fieldset>
      )}
      <div className="simulation-actions">
        <button className="primary-button" type="submit">
          Save profile
        </button>
        {agent && (
          <>
            <button
              className="secondary-button"
              type="button"
              onClick={() => void savePins()}
            >
              Save asset pins
            </button>
            <button
              className="secondary-button"
              type="button"
              onClick={() => void toggleEnabled()}
            >
              {agent.enabled ? "Pause profile" : "Recruit profile"}
            </button>
            {agent.profileKind === "custom" && (
              <button
                className="secondary-button"
                type="button"
                onClick={() => void toggleArchive()}
              >
                {agent.archived ? "Restore profile" : "Archive profile"}
              </button>
            )}
          </>
        )}
      </div>
      {message && <p role="status">{message}</p>}
    </form>
  );
}
