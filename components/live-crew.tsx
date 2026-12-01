"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { matchingSpecialties } from "../lib/companion-specialty";
import { Avatar } from "./art";
import type { AgentProfile } from "../lib/crew";
import { runStatusLabel } from "../lib/runs";

export function LiveCrew({ initialAgents }: { initialAgents: AgentProfile[] }) {
  const [agents, setAgents] = useState(initialAgents);
  const [showEnabledOnly, setShowEnabledOnly] = useState(false);
  const [readyOnly, setReadyOnly] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const activeWrites = useRef(new Set<string>());
  const [busy, setBusy] = useState(new Set<string>());
  const [errors, setErrors] = useState<Record<string, string>>({});

  const [choices, setChoices] = useState<
    { id: string; title: string }[] | null
  >(null);
  const [compareError, setCompareError] = useState("");
  const [compareTask, setCompareTask] = useState("");
  const [first, setFirst] = useState(agents[0]?.id ?? "");
  const [second, setSecond] = useState(agents[1]?.id ?? "");
  const currentTask = choices?.find((item) => item.id === compareTask);
  async function loadTasks() {
    try {
      const response = await fetch("/api/hideout/task-choices", {
        cache: "no-store",
      });
      if (!response.ok) throw new Error();
      const body = await response.json();
      setChoices(
        body.tasks.filter((t: { status: string }) => t.status === "ready"),
      );
      setCompareError("");
    } catch {
      setCompareError("Ready tasks could not be loaded.");
    }
  }
  async function toggle(agent: AgentProfile) {
    if (activeWrites.current.has(agent.id)) return;
    activeWrites.current.add(agent.id);
    setBusy(new Set(activeWrites.current));
    setErrors((current) => ({ ...current, [agent.id]: "" }));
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
      if (response.status === 409) {
        const latest = await fetch("/api/crew/" + agent.id, {
          cache: "no-store",
        });
        if (latest.ok) {
          const { agent: refreshed } = await latest.json();
          if (refreshed)
            setAgents((current) =>
              current.map((item) => (item.id === agent.id ? refreshed : item)),
            );
        }
      }
      if (!response.ok || !payload.agent)
        throw new Error(payload.error ?? "Crew state could not be saved.");
      setAgents((current) =>
        current.map((item) =>
          item.id === payload.agent!.id ? payload.agent! : item,
        ),
      );
    } catch (caught) {
      setErrors((current) => ({
        ...current,
        [agent.id]:
          caught instanceof Error
            ? caught.message
            : "Crew state could not be saved.",
      }));
    } finally {
      activeWrites.current.delete(agent.id);
      setBusy(new Set(activeWrites.current));
    }
  }

  const visibleAgents = agents.filter(
    (agent) =>
      Boolean(agent.archived) === showArchived &&
      (showArchived ||
        ((!showEnabledOnly || agent.enabled) &&
          (!readyOnly ||
            (agent.enabled &&
              agent.simulationAvailable &&
              agent.defaultHarnessAvailable &&
              agent.connectionStatus === "available")))),
  );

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
          <Link className="secondary-button" href="/prompts">
            Prompts
          </Link>
          <Link className="primary-button" href="/crew/new">
            Create agent
          </Link>
        </nav>
      </div>

      {agents.length > 1 && (
        <details
          className="panel"
          onToggle={(event) => {
            if (event.currentTarget.open && !choices) void loadTasks();
          }}
        >
          <summary>Compare companions for a task</summary>
          {compareError && (
            <p role="alert">
              {compareError}{" "}
              <button onClick={() => void loadTasks()}>Retry</button>
            </p>
          )}
          <label>
            Ready task
            <select
              value={compareTask}
              onChange={(event) => setCompareTask(event.target.value)}
            >
              <option value="">Choose task</option>
              {choices?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
          {[first, second].map((id, index) => {
            const agent = agents.find((a) => a.id === id);
            const fits = matchingSpecialties(
              currentTask?.title ?? "",
              agent?.specialties ?? [],
            );
            return (
              <div key={index}>
                <label>
                  {index ? "Second companion" : "First companion"}
                  <select
                    value={id}
                    onChange={(event) =>
                      (index ? setSecond : setFirst)(event.target.value)
                    }
                  >
                    {agents.map((a) => (
                      <option
                        key={a.id}
                        disabled={a.id === (index ? first : second)}
                        value={a.id}
                      >
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
                <p>{agent?.specialties.join(" · ")}</p>
                {currentTask && (
                  <p>
                    {fits.length
                      ? "Matching specialties: " + fits.join(", ")
                      : "No specialty terms in the task title."}
                  </p>
                )}
              </div>
            );
          })}
        </details>
      )}
      <div className="crew-grid live-crew-grid">
        <div className="crew-filter" role="group" aria-label="Crew filters">
          {agents.some((agent) => agent.archived) && (
            <button
              type="button"
              className="secondary-button"
              aria-pressed={showArchived}
              onClick={() => setShowArchived((current) => !current)}
            >
              Archived profiles
            </button>
          )}
          <button
            type="button"
            className="secondary-button"
            aria-pressed={showEnabledOnly}
            onClick={() => setShowEnabledOnly((current) => !current)}
          >
            {showEnabledOnly ? "Showing enabled crew" : "Enabled crew"}
          </button>
          <button
            className="secondary-button"
            type="button"
            aria-pressed={readyOnly}
            onClick={() => setReadyOnly((value) => !value)}
          >
            Ready for live work
          </button>
          <span className="form-note">
            {agents.filter((agent) => agent.enabled).length} enabled ·{" "}
            {agents.length} total
          </span>
        </div>
        {visibleAgents.map((agent) => (
          <article className="agent-card live-agent-card" key={agent.id}>
            <div className="agent-card-top">
              <Avatar agent={agent.templateId} size="lg" />
              <span
                className={`status-pill ${agent.enabled ? "status-green" : "status-purple"}`}
              >
                <span className="status-dot" />
                {agent.archived
                  ? "Archived"
                  : agent.enabled
                    ? "Enabled"
                    : "Not recruited"}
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
            <span className="form-note">
              {agent.queuedAssignments ?? 0} queued
            </span>
            {agent.currentRun && (
              <Link
                className="text-button"
                href={`/runs/${agent.currentRun.id}`}
              >
                {agent.currentRun.status === "completed"
                  ? "Review latest run"
                  : agent.currentRun.status === "failed" ||
                      agent.currentRun.status === "blocked"
                    ? "View blocked run"
                    : `View ${runStatusLabel(agent.currentRun.status).toLowerCase()}`}
                {agent.currentRun.title && " · " + agent.currentRun.title}
              </Link>
            )}
            {errors[agent.id] && (
              <p className="inline-error" role="alert">
                {errors[agent.id]}{" "}
                <button
                  type="button"
                  className="text-button"
                  disabled={busy.has(agent.id)}
                  onClick={() => toggle(agent)}
                >
                  Retry {agent.name}
                </button>
              </p>
            )}
            <div className="live-agent-actions">
              <Link className="text-button" href={`/crew/${agent.id}`}>
                View profile
              </Link>
              {!agent.archived && (
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => toggle(agent)}
                  disabled={busy.has(agent.id)}
                >
                  {busy.has(agent.id)
                    ? "Saving…"
                    : agent.enabled
                      ? `Disable ${agent.name}`
                      : `Recruit ${agent.name}`}
                </button>
              )}
            </div>
          </article>
        ))}
        {(showEnabledOnly || readyOnly) && visibleAgents.length === 0 && (
          <p className="empty-note" role="status">
            No enabled companions are available.
          </p>
        )}
      </div>
      <section className="panel rules-panel">
        <h2>Camp rules</h2>
        <p>Enabled companions use the permissions set on their profiles.</p>
      </section>
    </>
  );
}
