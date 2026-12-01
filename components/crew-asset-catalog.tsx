"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { CrewAssetKind } from "../lib/db/crew-assets";

type Asset = {
  id: string;
  name: string;
  kind: CrewAssetKind;
  version: number;
  body?: string;
  runtimeKey?: string;
};
export function CrewAssetCatalog({
  initialAssets,
}: {
  initialAssets: Asset[];
}) {
  const router = useRouter();
  const [assets, setAssets] = useState(initialAssets);
  const [draft, setDraft] = useState({
    name: "",
    body: "",
    kind: "skill" as CrewAssetKind,
  });
  const [message, setMessage] = useState("");
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(
    null,
  );
  async function update(asset: Asset, patch: Partial<Asset>) {
    const response = await fetch("/api/crew/assets", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...asset, ...patch }),
    });
    const body = await response.json();
    if (!response.ok || !body.asset)
      return setMessage(body.error ?? "Asset could not be updated.");
    setAssets((current) =>
      current.map((entry) => (entry.id === asset.id ? body.asset : entry)),
    );
    setEditing(null);
    router.refresh();
    setMessage(
      "Asset updated. Choose the new version on a Crew profile to update its pin.",
    );
  }
  async function create() {
    const response = await fetch("/api/crew/assets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft),
    });
    const body = await response.json();
    if (!response.ok || !body.asset)
      return setMessage(body.error ?? "Asset could not be created.");
    setAssets((current) => [...current, body.asset]);
    setDraft({ name: "", body: "", kind: "skill" });
    router.refresh();
    setMessage("Asset created. Pin it from the profile editor.");
  }
  return (
    <details className="crew-instructions">
      <summary>Asset catalog</summary>
      <p className="form-note">
        Publish reusable instructions, rules, skills, or text commands. Updating
        an asset creates a new version you can pin to a Crew profile.
      </p>
      <div className="simulation-form">
        <label className="simulation-field">
          New asset name
          <input
            value={draft.name}
            maxLength={120}
            onChange={(event) =>
              setDraft({ ...draft, name: event.target.value })
            }
          />
        </label>
        <label className="simulation-field">
          Type
          <select
            value={draft.kind}
            onChange={(event) =>
              setDraft({ ...draft, kind: event.target.value as CrewAssetKind })
            }
          >
            <option value="skill">Skill</option>
            <option value="rule">Rule</option>
            <option value="instruction">Instruction</option>
            <option value="command">Text command</option>
          </select>
        </label>
        <label className="simulation-field">
          Body
          <textarea
            value={draft.body}
            maxLength={20000}
            onChange={(event) =>
              setDraft({ ...draft, body: event.target.value })
            }
          />
        </label>
        <button
          className="secondary-button"
          type="button"
          disabled={!draft.name.trim() || !draft.body.trim()}
          onClick={() => void create()}
        >
          Create asset
        </button>
      </div>
      {assets.map((asset) => (
        <div className="simulation-form" key={asset.id}>
          <strong>
            {asset.name} · v{asset.version}
          </strong>
          <span className="muted">
            {asset.kind}
            {asset.runtimeKey ? " · managed by the runner" : ""}
          </span>
          {asset.kind === "tool" && (
            <p className="form-note">
              Requires Library read permission and a selected Library source.
              Runs on qualified OpenCode runners.
            </p>
          )}
          {!asset.runtimeKey &&
            (editing?.id === asset.id ? (
              <>
                <label className="simulation-field">
                  Asset text
                  <textarea
                    value={editing.body}
                    onChange={(event) =>
                      setEditing({ ...editing, body: event.target.value })
                    }
                  />
                </label>
                <div className="simulation-actions">
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => setEditing(null)}
                  >
                    Cancel
                  </button>
                  <button
                    className="primary-button"
                    type="button"
                    disabled={!editing.body.trim()}
                    onClick={() => void update(asset, { body: editing.body })}
                  >
                    Publish version
                  </button>
                </div>
              </>
            ) : (
              <button
                className="secondary-button"
                type="button"
                onClick={() =>
                  setEditing({ id: asset.id, body: asset.body ?? "" })
                }
              >
                Edit asset
              </button>
            ))}
        </div>
      ))}
      {message && <p role="status">{message}</p>}
    </details>
  );
}
