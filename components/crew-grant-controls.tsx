"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { AgentProfile } from "../lib/crew";

type Grant = {
  capabilityId: string;
  requested: boolean;
  effective: boolean;
  available: boolean;
  reason: string;
  approvalRequired: boolean;
};

async function readGrants(agentId: string) {
  const response = await fetch(`/api/crew/${agentId}/grants`, {
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Permissions could not be loaded.");
  return response.json() as Promise<{
    grants: Grant[];
    agent: { version: number };
  }>;
}

export function CrewGrantControls({ agent }: { agent: AgentProfile }) {
  const router = useRouter();
  const [grants, setGrants] = useState<Grant[]>([]);
  const [version, setVersion] = useState(agent.version);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  useEffect(() => {
    let active = true;
    readGrants(agent.id)
      .then((body) => {
        if (!active) return;
        setGrants(body.grants);
        setVersion(body.agent.version);
      })
      .catch(() => {
        if (active) setError("Permissions could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [agent.id, agent.version]);

  async function toggle(grant: Grant) {
    setPending(true);
    try {
      const response = await fetch(`/api/crew/${agent.id}/grants`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          capabilityId: grant.capabilityId,
          enabled: !grant.requested,
          version,
        }),
      });
      const body = await response.json();
      if (!response.ok) {
        if (response.status === 409) {
          const latest = await readGrants(agent.id);
          setGrants(latest.grants);
          setVersion(latest.agent.version);
        }
        setError(body.error ?? "Permission could not be saved.");
        return;
      }
      setGrants(body.grants);
      setVersion(body.agent.version);
      setError("");
      router.refresh();
    } catch {
      setError("Permission could not be saved.");
    } finally {
      setPending(false);
    }
  }
  return (
    <details className="crew-instructions">
      <summary>Permissions</summary>
      <p className="form-note">
        Only scoped capabilities become effective for an assignment.
      </p>
      {grants.map((grant) => (
        <label key={grant.capabilityId} className="simulation-field">
          <input
            type="checkbox"
            checked={grant.requested}
            disabled={pending || !grant.available}
            onChange={() => void toggle(grant)}
          />{" "}
          {grant.capabilityId.replaceAll("_", " ")}{" "}
          {!grant.available && <span className="muted">({grant.reason})</span>}
        </label>
      ))}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
