"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CAPABILITIES, type CapabilityId } from "../lib/agent-policy";

type AgentGrantsResponse = {
  liveHarness?: string | null;
  agent: { id: string; version: number };
  grants: Array<{
    capabilityId: CapabilityId;
    requested: boolean;
    effective: boolean;
    available: boolean;
    reason: string;
    approvalRequired: boolean;
  }>;
};

type CrewAgent = { id: string; name: string; enabled: boolean };

type LiveWorkshopProps = { agentId?: string; agentName?: string };

function parseAgents(value: unknown): CrewAgent[] {
  const rows =
    Array.isArray(value) || !value || typeof value !== "object"
      ? value
      : "agents" in value
        ? value.agents
        : [];
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const item = row as Record<string, unknown>;
    if (typeof item.id !== "string" || typeof item.name !== "string") return [];
    return [{ id: item.id, name: item.name, enabled: item.enabled !== false }];
  });
}

export function LiveWorkshopContent({ agentId, agentName }: LiveWorkshopProps) {
  const [agents, setAgents] = useState<CrewAgent[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [agentsLoading, setAgentsLoading] = useState(!agentId);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [rosterRetry, setRosterRetry] = useState(0);
  const [grantFilter, setGrantFilter] = useState("all");
  const activeAgentId = agentId ?? selectedAgentId;
  const activeAgentName =
    agentName ?? agents.find((agent) => agent.id === activeAgentId)?.name;

  useEffect(() => {
    if (agentId) return;
    const controller = new AbortController();
    let active = true;
    void Promise.resolve().then(async () => {
      try {
        const response = await fetch("/api/crew", {
          cache: "no-store",
          signal: controller.signal,
        });
        const body = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(
            body && typeof body.error === "string"
              ? body.error
              : "Companions could not be loaded.",
          );
        }
        if (!active) return;
        setAgents(parseAgents(body).filter((agent) => agent.enabled));
        setAgentsError(null);
      } catch (cause) {
        if (!active || controller.signal.aborted) return;
        setAgentsError(
          cause instanceof Error
            ? cause.message
            : "Companions could not be loaded.",
        );
      } finally {
        if (active) setAgentsLoading(false);
      }
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [agentId, rosterRetry]);

  const [data, setData] = useState<AgentGrantsResponse | null>(null);
  const [loading, setLoading] = useState(Boolean(activeAgentId));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<CapabilityId | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal, preserveError = false) => {
      if (!activeAgentId) {
        setData(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      if (!preserveError) setError(null);
      try {
        const response = await fetch(`/api/crew/${activeAgentId}/grants`, {
          cache: "no-store",
          signal,
        });
        const body = (await response.json().catch(() => null)) as
          AgentGrantsResponse | { error?: string } | null;
        if (!response.ok) {
          throw new Error(
            body && "error" in body && body.error
              ? body.error
              : "Stored gear could not be loaded.",
          );
        }
        if (signal?.aborted) return;
        const refreshed = body as AgentGrantsResponse;
        setData(refreshed);
        return refreshed;
      } catch (cause) {
        if (signal?.aborted) return;
        setError(
          cause instanceof Error
            ? cause.message
            : "Stored gear is unavailable.",
        );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [activeAgentId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => load(controller.signal));
    return () => controller.abort();
  }, [load]);

  async function toggle(capabilityId: CapabilityId, enabled: boolean) {
    if (!activeAgentId || !data || data.agent.id !== activeAgentId || saving)
      return;
    setSaving(capabilityId);
    let conflict = false;
    try {
      const response = await fetch(`/api/crew/${activeAgentId}/grants`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          capabilityId,
          enabled,
          version: data.agent.version,
        }),
      });
      const body = (await response.json().catch(() => null)) as
        AgentGrantsResponse | { error?: string } | null;
      if (!response.ok) {
        conflict = response.status === 409;
        throw new Error(
          body && "error" in body && body.error
            ? body.error
            : "Gear could not be updated.",
        );
      }
      setError(null);
      setData(body as AgentGrantsResponse);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Gear could not be updated.",
      );
      const refreshed = await load(undefined, true);
      if (conflict && refreshed) {
        const current = new Map(
          refreshed.grants.map((row) => [row.capabilityId, row]),
        );
        const changed = data.grants.flatMap((previous) => {
          const row = current.get(previous.capabilityId);
          if (
            !row ||
            (row.requested === previous.requested &&
              row.effective === previous.effective)
          )
            return [];
          return [
            CAPABILITIES.find((gear) => gear.id === row.capabilityId)?.label ??
              row.capabilityId,
          ];
        });
        setError(
          changed.length
            ? `Grants changed elsewhere (${changed.join(", ")}). Review the current settings and retry.`
            : "This companion changed elsewhere. The current grant settings match your previous view. Retry your change.",
        );
      }
    } finally {
      setSaving(null);
    }
  }

  const selectedGrantMap = useMemo(
    () => new Map(data?.grants.map((grant) => [grant.capabilityId, grant])),
    [data],
  );

  return (
    <div className="live-workshop" aria-live="polite">
      <span className="eyebrow">Tools & permissions</span>
      <p className="modal-lede">
        {activeAgentName
          ? `Requested gear for ${activeAgentName}. The server matches selected gear to each quest and runner.`
          : "Choose an enabled companion to inspect stored requested gear."}
      </p>
      <div className="live-workshop-meta">
        <span className="status-chip status-purple">
          {data?.liveHarness
            ? `${data.liveHarness}: available for scoped drafts`
            : "Provider: Disconnected"}
        </span>
      </div>

      {!agentId ? (
        <section aria-label="Enabled companions" className="workshop-picker">
          <strong>Companion</strong>
          {agentsLoading ? (
            <p className="muted" role="status">
              Loading enabled companions…
            </p>
          ) : agentsError ? (
            <div className="panel" role="alert">
              <p className="muted">{agentsError}</p>
              <button
                className="button button-secondary"
                type="button"
                onClick={() => {
                  setAgentsLoading(true);
                  setRosterRetry((attempt) => attempt + 1);
                }}
              >
                Try again
              </button>
            </div>
          ) : agents.length ? (
            <div className="workshop-picker-list">
              {agents.map((agent) => (
                <button
                  className="workshop-row"
                  type="button"
                  key={agent.id}
                  aria-pressed={selectedAgentId === agent.id}
                  disabled={saving !== null}
                  onClick={() => {
                    if (selectedAgentId === agent.id) return;
                    setData(null);
                    setLoading(true);
                    setSelectedAgentId(agent.id);
                    setError(null);
                  }}
                >
                  <span>
                    <strong>{agent.name}</strong>
                    <small>Enabled companion</small>
                  </span>
                  <span>
                    {selectedAgentId === agent.id ? "Selected" : "Select"}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="panel" role="status">
              <strong>No enabled companions</strong>
              <p className="muted">
                Enable a companion in Crew before managing Workshop gear.
              </p>
            </div>
          )}
        </section>
      ) : null}

      {!activeAgentId ? null : loading ? (
        <p className="muted" role="status">
          Loading stored gear…
        </p>
      ) : error && !data ? (
        <div className="panel" role="alert">
          <strong>Workshop unavailable</strong>
          <p className="muted">{error}</p>
          <button
            className="button button-secondary"
            type="button"
            onClick={() => void load()}
          >
            Try again
          </button>
        </div>
      ) : (
        <>
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          <label>
            Filter capabilities
            <select
              value={grantFilter}
              onChange={(event) => setGrantFilter(event.target.value)}
            >
              <option value="all">All capabilities</option>
              <option value="requested">Requested</option>
              <option value="effective">Effective</option>
              <option value="unavailable">Unavailable</option>
            </select>
          </label>
          <div className="live-workshop-list">
            {CAPABILITIES.map((capability) => {
              const grant = selectedGrantMap.get(capability.id);
              if (
                !grant ||
                (grantFilter === "requested" && !grant.requested) ||
                (grantFilter === "effective" && !grant.effective) ||
                (grantFilter === "unavailable" && grant.available)
              )
                return null;
              return (
                <article className="live-workshop-row" key={capability.id}>
                  <div className="live-workshop-copy">
                    <div className="live-workshop-title">
                      <strong>{capability.gear}</strong>
                      <span>{capability.label}</span>
                    </div>
                    <p>{capability.description}</p>
                    <p className="form-note">{grant.reason}</p>
                  </div>
                  <label className="grant-toggle">
                    <span>Request {capability.gear}</span>
                    <input
                      type="checkbox"
                      aria-label={`Request ${capability.gear}`}
                      checked={grant.requested}
                      disabled={saving !== null}
                      onChange={(event) =>
                        void toggle(capability.id, event.target.checked)
                      }
                    />
                  </label>
                  <div className="live-workshop-status">
                    <span className="form-note">
                      {grant.requested ? "Requested" : "Not requested"}
                      {grant.effective ? " · Effective" : " · Not effective"}
                    </span>
                    {grant.approvalRequired ? (
                      <span className="status-chip status-gold">
                        Requires approval
                      </span>
                    ) : grant.effective ? (
                      <span className="status-chip status-green">
                        Available for simulation
                      </span>
                    ) : grant.available ? (
                      <span className="status-chip">Available to request</span>
                    ) : (
                      <span className="status-chip status-purple">
                        Unavailable
                      </span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
          <p className="tiny-note">
            {data?.liveHarness
              ? "The local runner can use selected Library context and return a draft. Native tools are disabled."
              : "The simulation can read selected Library context and save drafts."}
          </p>
          <p className="tiny-note">
            Requested access is saved per companion. Effective access is still
            checked by the server when a run starts.
          </p>
        </>
      )}
    </div>
  );
}
