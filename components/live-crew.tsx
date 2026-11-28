"use client";

import Link from "next/link";
import { useState } from "react";
import { Avatar } from "./art";
import { useCamp } from "./camp";
import type { AgentProfile } from "../lib/crew";
import { runStatusLabel } from "../lib/runs";

export function LiveCrew({ initialAgents }: { initialAgents: AgentProfile[] }) {
  const { openWorkshop } = useCamp();
  const [agents, setAgents] = useState(initialAgents);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function toggle(agent: AgentProfile) {
    setBusyId(agent.id);
    setError(null);
    try {
      const response = await fetch(`/api/crew/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          version: agent.version,
          enabled: !agent.enabled,
        }),
      });
      const payload = (await response.json()) as {
        agent?: AgentProfile;
        error?: string;
      };
      if (!response.ok || !payload.agent)
        throw new Error(payload.error ?? "Crew state could not be saved.");
      setAgents((current) =>
        current.map((item) =>
          item.id === payload.agent!.id ? payload.agent! : item,
        ),
      );
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Crew state could not be saved.",
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <div className="screen-heading live-crew-heading">
        <div>
          <span className="eyebrow">Saved companions</span>
          <h1>Crew camp</h1>
          <p className="screen-description">
            Recruit the companions you want nearby.
          </p>
        </div>
        <nav className="crew-tools" aria-label="Crew tools">
          <button
            type="button"
            className="secondary-button"
            onClick={openWorkshop}
          >
            Workshop
          </button>
          <Link className="secondary-button" href="/prompts">
            Prompts
          </Link>
        </nav>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <div className="crew-grid live-crew-grid">
        {agents.map((agent) => (
          <article className="agent-card live-agent-card" key={agent.id}>
            <div className="agent-card-top">
              <Avatar agent={agent.templateId} size="lg" />
              <span
                className={`status-pill ${agent.enabled ? "status-green" : "status-purple"}`}
              >
                <span className="status-dot" />
                {agent.enabled ? "Enabled" : "Not recruited"}
              </span>
            </div>
            <h2>{agent.name}</h2>
            <p>{agent.role}</p>
            <span className="agent-purpose">{agent.purpose}</span>
            <div
              className="live-agent-status"
              aria-label={`${agent.name} availability`}
            >
              <span>
                {agent.connectionStatus === "available"
                  ? "Runner available"
                  : "Disconnected"}
              </span>
              <span>
                {agent.simulationAvailable
                  ? "Simulation available"
                  : "Simulation unavailable"}
              </span>
            </div>
            {agent.currentRun && (
              <Link
                className="text-button"
                href={`/runs/${agent.currentRun.id}`}
              >
                {runStatusLabel(agent.currentRun.status)}
              </Link>
            )}
            <div className="live-agent-actions">
              <Link className="text-button" href={`/crew/${agent.id}`}>
                View profile
              </Link>
              <button
                className="secondary-button"
                type="button"
                onClick={() => toggle(agent)}
                disabled={busyId === agent.id}
              >
                {busyId === agent.id
                  ? "Saving…"
                  : agent.enabled
                    ? `Disable ${agent.name}`
                    : `Recruit ${agent.name}`}
              </button>
            </div>
          </article>
        ))}
      </div>
      <section className="panel rules-panel">
        <h2>Camp rules</h2>
        <p>Enabled companions use the permissions set in Workshop.</p>
      </section>
    </>
  );
}
