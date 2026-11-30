"use client";

/* The compact workflow renderer intentionally accepts JSON-shaped API data. */
/* eslint-disable @typescript-eslint/no-explicit-any */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  renderWorkflowPromptParts,
  workflowPromptKeyForProductWorkflow,
  type WorkflowPrompt,
} from "../lib/prompt-template";

type Kind =
  | "weekly-closeout"
  | "work-session"
  | "handoff"
  | "source-impact"
  | "getting-started"
  | "outcomes"
  | "review-digest"
  | "recovery"
  | "presentation";
type Props = { kind: Kind };
type Json = Record<string, any>;

const titles: Record<Kind, [string, string]> = {
  "weekly-closeout": [
    "Weekly closeout",
    "Review the week, name what carried forward, and approve the next draft.",
  ],
  "work-session": [
    "Timeboxed session",
    "Choose a small window and keep your place without reopening the task tree.",
  ],
  handoff: [
    "Project handoff",
    "Prepare a portable, owner-reviewed summary for the next person.",
  ],
  "source-impact": [
    "Source impact",
    "Trace a changed source to the work that relied on it.",
  ],
  "getting-started": [
    "Your first workflow",
    "A small, resumable path from thought to task to this week.",
  ],
  outcomes: [
    "Outcome scorecard",
    "Record review reasons and see evidence by work type and companion.",
  ],
  "review-digest": [
    "Review digest",
    "One quiet, local place for waiting drafts, overdue follow-ups, and decisions.",
  ],
  recovery: [
    "Recovery center",
    "See only verified backup evidence and what is still device-only.",
  ],
  presentation: [
    "Presentation mode",
    "Preview the screen with names and source text safely masked.",
  ],
};

function requestId() {
  return crypto.randomUUID();
}

export function ProductWorkflow({ kind }: Props) {
  const [data, setData] = useState<Json>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [request, setRequest] = useState(requestId);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/product-workflows/${kind}`, {
        cache: "no-store",
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Workflow unavailable.");
      setData(body);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Workflow unavailable.",
      );
    } finally {
      setLoading(false);
    }
  }, [kind]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function save(payload: Json, status = "draft") {
    setNotice("");
    setError("");
    try {
      const response = await fetch(`/api/product-workflows/${kind}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: request, payload, status }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Could not save.");
      setNotice("Saved locally.");
      setRequest(requestId);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save.");
    }
  }

  const [title, subtitle] = titles[kind];
  return (
    <main className="product-workflow-shell" aria-busy={loading}>
      <div className="product-workflow-heading">
        <div>
          <p className="eyebrow">Momentum workflow</p>
          <h1>{title}</h1>
          <p>{subtitle}</p>
        </div>
        <Link className="quiet-link" href="/">
          Back to Hideout
        </Link>
      </div>
      {error && (
        <div className="workflow-alert" role="alert">
          {error}{" "}
          <button type="button" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}
      {notice && (
        <div className="workflow-success" role="status">
          {notice}
        </div>
      )}
      <WorkflowAssist kind={kind} data={data} />
      {kind === "weekly-closeout" && <Closeout data={data} save={save} />}
      {kind === "work-session" && <Session data={data} save={save} />}
      {kind === "handoff" && <Handoff data={data} save={save} />}
      {kind === "source-impact" && <SourceImpact data={data} save={save} />}
      {kind === "getting-started" && <GettingStarted data={data} save={save} />}
      {kind === "outcomes" && <Outcomes data={data} save={save} />}
      {kind === "review-digest" && <Digest data={data} save={save} />}
      {kind === "recovery" && <Recovery data={data} />}
      {kind === "presentation" && <Presentation data={data} save={save} />}
    </main>
  );
}

function WorkflowAssist({ kind, data }: { kind: Kind; data: Json }) {
  const promptKey = workflowPromptKeyForProductWorkflow(kind);
  const [agents, setAgents] = useState<Json[]>([]);
  const [selectedAgent, setSelectedAgent] = useState("auto");
  const [prompt, setPrompt] = useState<WorkflowPrompt | null>(null);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!promptKey) return;
    void fetch("/api/crew", { cache: "no-store" })
      .then((response) => response.json())
      .then((body) => setAgents(Array.isArray(body.agents) ? body.agents : []))
      .catch(() => setAgents([]));
    void fetch(`/api/prompts?${new URLSearchParams()}`, { cache: "no-store" })
      .then((response) => response.json())
      .then((body) => {
        const match = Array.isArray(body.prompts)
          ? body.prompts.find(
              (entry: WorkflowPrompt) => entry.key === promptKey,
            )
          : null;
        setPrompt(match ?? null);
      })
      .catch(() => setPrompt(null));
  }, [promptKey]);
  if (!promptKey || !prompt) return null;
  const currentPrompt = prompt;
  function showPreview() {
    try {
      const parts = renderWorkflowPromptParts(currentPrompt.body, {
        context: "",
        week_start: String(data.weekStart ?? "current week"),
        project_name: "Selected project",
        source_title: "Selected source",
        session_minutes: "25",
        task_title: "Selected task",
        goal: "Owner-approved goal",
        companion_name:
          selectedAgent === "auto"
            ? "Auto-routed companion"
            : "Selected companion",
        companion_role: "Workspace companion",
      });
      setPreview(
        `${parts.beforeContext}[approved workflow context]${parts.afterContext}`,
      );
      setError("");
    } catch {
      setError("The workflow prompt could not be previewed.");
    }
  }
  return (
    <section
      className="workflow-assist"
      aria-label="Optional workflow assistant"
    >
      <div>
        <strong>Optional assistant preview</strong>
        <p className="workflow-muted">
          Auto routing stays off until you explicitly choose a companion and
          approve a real task.
        </p>
      </div>
      <label className="field-label">
        Routing
        <select
          value={selectedAgent}
          onChange={(event) => setSelectedAgent(event.target.value)}
        >
          <option value="auto">Auto (preview only)</option>
          {agents
            .filter((agent) => agent.enabled)
            .map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
        </select>
      </label>
      <button type="button" className="secondary-button" onClick={showPreview}>
        Preview task prompt
      </button>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {preview && (
        <pre
          className="workflow-prompt-preview"
          aria-label="Task prompt preview"
        >
          {preview}
        </pre>
      )}
    </section>
  );
}

function Card({
  children,
  title,
  description,
}: {
  children: React.ReactNode;
  title: string;
  description?: string;
}) {
  return (
    <section className="workflow-card">
      <h2>{title}</h2>
      {description && <p className="workflow-muted">{description}</p>}
      {children}
    </section>
  );
}
function SaveButton({ label = "Save draft" }: { label?: string }) {
  return (
    <button className="primary-button" type="submit">
      {label}
    </button>
  );
}

function Closeout({
  data,
  save,
}: {
  data: Json;
  save: (p: Json, s?: string) => Promise<void>;
}) {
  const [choices, setChoices] = useState<Record<string, string>>({});
  const grouped = useMemo(() => {
    const items = Array.isArray(data.items) ? data.items : [];
    return {
      completed: items.filter((x: Json) =>
        ["done", "completed"].includes(x.status),
      ),
      open: items.filter(
        (x: Json) => !["done", "completed"].includes(x.status),
      ),
    };
  }, [data.items]);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save(
          { weekStart: data.weekStart, decisions: choices },
          "reviewed",
        );
      }}
      className="workflow-grid"
    >
      <Card
        title={`Week of ${data.weekStart ?? "current week"}`}
        description="Every item gets an explicit carry, drop, or keep decision."
      >
        <div className="workflow-columns">
          <div>
            <h3>Completed</h3>
            {grouped.completed.length ? (
              grouped.completed.map((item: Json) => (
                <DecisionRow
                  key={item.id}
                  item={item}
                  choices={choices}
                  setChoices={setChoices}
                />
              ))
            ) : (
              <p className="workflow-muted">Nothing completed yet.</p>
            )}
          </div>
          <div>
            <h3>Still open</h3>
            {grouped.open.length ? (
              grouped.open.map((item: Json) => (
                <DecisionRow
                  key={item.id}
                  item={item}
                  choices={choices}
                  setChoices={setChoices}
                />
              ))
            ) : (
              <p className="workflow-muted">No open work.</p>
            )}
          </div>
        </div>
        <div className="workflow-actions">
          <SaveButton label="Save closeout" />
          <Link className="secondary-button" href="/work-session">
            Start a focused session
          </Link>
        </div>
      </Card>
      <Card
        title="Next-week draft"
        description="This draft stays in Momentum until you approve it from the weekly editor."
      >
        <p>
          {Object.values(choices).filter((x) => x === "carry").length} items
          marked to carry forward.
        </p>
        <p className="workflow-muted">
          Dropped work is recorded as an intentional decision, not silently
          removed.
        </p>
      </Card>
    </form>
  );
}
function DecisionRow({
  item,
  choices,
  setChoices,
}: {
  item: Json;
  choices: Json;
  setChoices: (v: Json) => void;
}) {
  return (
    <div className="workflow-row">
      <div>
        <strong>{item.title}</strong>
        <span>{item.projectName ?? "No project"}</span>
      </div>
      <select
        aria-label={`Decision for ${item.title}`}
        value={choices[item.id] ?? "keep"}
        onChange={(e) => setChoices({ ...choices, [item.id]: e.target.value })}
      >
        <option value="keep">Keep noted</option>
        <option value="carry">Carry forward</option>
        <option value="drop">Intentionally drop</option>
      </select>
    </div>
  );
}

function Session({
  data,
  save,
}: {
  data: Json;
  save: (p: Json, s?: string) => Promise<void>;
}) {
  const choices = Array.isArray(data.choices) ? data.choices : [];
  const [minutes, setMinutes] = useState(25);
  const [selected, setSelected] = useState<string[]>([]);
  const [started, setStarted] = useState(false);
  const [stopped, setStopped] = useState<string | null>(null);
  const toggle = (id: string) =>
    setSelected((old) =>
      old.includes(id) ? old.filter((x) => x !== id) : [...old, id],
    );
  return (
    <div className="workflow-grid">
      <Card
        title="Set the window"
        description="Ready tasks from This Week are suggested below; choose only what fits."
      >
        <div className="choice-row" role="group" aria-label="Session length">
          {[10, 25, 50].map((value) => (
            <button
              type="button"
              key={value}
              className={minutes === value ? "choice selected" : "choice"}
              onClick={() => setMinutes(value)}
            >
              {value} min
            </button>
          ))}
        </div>
        {choices.length ? (
          <div className="workflow-list">
            {choices.map((item: Json) => (
              <label className="check-row" key={item.id}>
                <input
                  type="checkbox"
                  checked={selected.includes(item.id)}
                  onChange={() => toggle(item.id)}
                />
                <span>
                  <strong>{item.title}</strong>
                  <small>
                    {item.projectName ?? "No project"} ·{" "}
                    {item.estimateMinutes ?? "No estimate"} min
                  </small>
                </span>
              </label>
            ))}
          </div>
        ) : (
          <p className="workflow-muted">
            No ready tasks are listed in This Week.
          </p>
        )}
        <div className="workflow-actions">
          <button
            type="button"
            className="primary-button"
            onClick={() => {
              setStarted(true);
              setStopped(null);
              void save(
                {
                  minutes,
                  taskIds: selected,
                  startedAt: new Date().toISOString(),
                },
                "active",
              );
            }}
          >
            {started ? "Session running" : "Start session"}
          </button>
          {started && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                const at = new Date().toISOString();
                setStopped(at);
                void save(
                  {
                    minutes,
                    taskIds: selected,
                    startedAt: new Date().toISOString(),
                    stoppedAt: at,
                  },
                  "stopped",
                );
              }}
            >
              Save where I stopped
            </button>
          )}
        </div>
        {stopped && (
          <p className="workflow-success">
            Stopped at {new Date(stopped).toLocaleTimeString()}.
          </p>
        )}
      </Card>
    </div>
  );
}

function Handoff({
  data,
  save,
}: {
  data: Json;
  save: (p: Json, s?: string) => Promise<void>;
}) {
  const projects = Array.isArray(data.projects) ? data.projects : [];
  const [projectId, setProjectId] = useState("");
  const project = projects.find((x: Json) => x.id === projectId);
  const [decisions, setDecisions] = useState("");
  return (
    <form
      className="workflow-grid"
      onSubmit={(e) => {
        e.preventDefault();
        if (project)
          void save(
            {
              projectId,
              goal: project.description,
              currentState: project.state,
              nextAction: project.nextAction,
              pendingDecisions: decisions,
            },
            "reviewed",
          );
      }}
    >
      <Card title="Choose a project">
        <label className="field-label">
          Project
          <select
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            required
          >
            <option value="">Choose a project…</option>
            {projects.map((p: Json) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {project && (
          <div className="workflow-preview">
            <h3>{project.name}</h3>
            <p>{project.description || "No goal written yet."}</p>
            <p>
              <strong>Next:</strong>{" "}
              {project.nextAction || "No next action recorded."}
            </p>
          </div>
        )}
        <label className="field-label">
          Pending decisions
          <textarea
            value={decisions}
            onChange={(e) => setDecisions(e.target.value)}
            placeholder="What should a returning collaborator decide?"
          />
        </label>
        <SaveButton label="Save handoff packet" />
      </Card>
    </form>
  );
}

function SourceImpact({
  data,
  save,
}: {
  data: Json;
  save: (p: Json, s?: string) => Promise<void>;
}) {
  const choices = Array.isArray(data.choices) ? data.choices : [];
  const [selected, setSelected] = useState<Json | null>(null);
  const [impact, setImpact] = useState<Json | null>(null);
  const [review, setReview] = useState<Record<string, string>>({});
  const select = (item: Json) => {
    setSelected(item);
    void fetch(`/api/product-workflows/source-impact?itemId=${item.id}`)
      .then((r) => r.json())
      .then(setImpact);
  };
  const links = Array.isArray(impact?.choices?.links)
    ? impact.choices.links
    : [];
  return (
    <div className="workflow-grid">
      <Card title="Canonical sources">
        <div className="workflow-list">
          {choices.map((x: Json) => (
            <button
              type="button"
              className="workflow-list-item"
              key={x.id}
              onClick={() => select(x)}
            >
              <strong>{x.title}</strong>
              <span>
                {x.kind} · version {x.version}
              </span>
            </button>
          ))}
          {!choices.length && (
            <p className="workflow-muted">No active canonical notes found.</p>
          )}
        </div>
      </Card>
      {selected && (
        <Card
          title={`Impact of ${selected.title}`}
          description="Each relationship stays unchanged until you choose what needs revisiting."
        >
          <p>
            {impact?.choices?.item?.body
              ? String(impact.choices.item.body).slice(0, 220)
              : "Loading selected source…"}
          </p>
          {links.map((x: Json) => (
            <label className="workflow-row" key={`${x.subjectType}-${x.id}`}>
              <span>
                <strong>{x.title}</strong>
                <small>{x.subjectType}</small>
              </span>
              <select
                aria-label={`Review ${x.title}`}
                value={review[x.id] ?? "leave"}
                onChange={(e) =>
                  setReview({ ...review, [x.id]: e.target.value })
                }
              >
                <option value="leave">Leave for now</option>
                <option value="revisit">Revisit</option>
                <option value="resolved">Mark reviewed</option>
              </select>
            </label>
          ))}
          <button
            type="button"
            className="primary-button"
            onClick={() =>
              void save(
                { sourceId: selected.id, decisions: review },
                "reviewed",
              )
            }
          >
            Save review choices
          </button>
        </Card>
      )}
    </div>
  );
}

function GettingStarted({
  save,
}: {
  data: Json;
  save: (p: Json, s?: string) => Promise<void>;
}) {
  const [step, setStep] = useState(1);
  const [thought, setThought] = useState("");
  return (
    <Card
      title={`Step ${step} of 3`}
      description="This guide is resumable and stays local to this workspace."
    >
      <ol className="workflow-steps">
        <li className={step === 1 ? "active" : ""}>Capture a thought</li>
        <li className={step === 2 ? "active" : ""}>Turn it into a task</li>
        <li className={step === 3 ? "active" : ""}>Add it to This Week</li>
      </ol>
      {step === 1 && (
        <label className="field-label">
          Your thought
          <textarea
            autoFocus
            value={thought}
            onChange={(e) => setThought(e.target.value)}
            placeholder="What do you want to remember?"
          />
        </label>
      )}
      {step > 1 && <p>“{thought}” is ready for the next step.</p>}
      <div className="workflow-actions">
        {step > 1 && (
          <button
            type="button"
            className="secondary-button"
            onClick={() => setStep(step - 1)}
          >
            Back
          </button>
        )}
        {step < 3 ? (
          <button
            type="button"
            className="primary-button"
            disabled={!thought.trim()}
            onClick={() => {
              setStep(step + 1);
              void save({ step: step + 1, thought }, "in_progress");
            }}
          >
            Continue
          </button>
        ) : (
          <button
            type="button"
            className="primary-button"
            onClick={() =>
              void save(
                {
                  step: 3,
                  thought,
                  addToThisWeek: true,
                  captureRequestId: requestId(),
                  taskRequestId: requestId(),
                },
                "complete",
              )
            }
          >
            Finish and add to This Week
          </button>
        )}
      </div>
    </Card>
  );
}

function Outcomes({
  data,
  save,
}: {
  data: Json;
  save: (p: Json, s?: string) => Promise<void>;
}) {
  const summary = Array.isArray(data.summary) ? data.summary : [];
  const [reason, setReason] = useState("");
  return (
    <div className="workflow-grid">
      <Card title="Evidence by work type">
        <div className="workflow-table">
          <div className="workflow-table-head">
            <span>Type</span>
            <span>Companion</span>
            <span>Reviews</span>
            <span>Accepted</span>
            <span>Revised</span>
          </div>
          {summary.length ? (
            summary.map((x: Json) => (
              <div
                className="workflow-table-row"
                key={`${x.taskType}-${x.companion}`}
              >
                <span>{x.taskType}</span>
                <span>{x.companion}</span>
                <span>{x.reviews}</span>
                <span>{x.accepted}</span>
                <span>{x.revised}</span>
              </div>
            ))
          ) : (
            <p className="workflow-muted">
              No reviewed runs yet. Mock and real provider outcomes appear here
              after owner review.
            </p>
          )}
        </div>
      </Card>
      <Card title="Record a review reason">
        <label className="field-label">
          Why was the draft accepted or revised?
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="primary-button"
          onClick={() => void save({ reason }, "recorded")}
        >
          Record feedback
        </button>
        <p className="workflow-muted">
          Auto routing stays off unless you opt in later.
        </p>
      </Card>
    </div>
  );
}

function Digest({
  data,
  save,
}: {
  data: Json;
  save: (p: Json, s?: string) => Promise<void>;
}) {
  const suggestions = Array.isArray(data.suggestions) ? data.suggestions : [];
  const followUps = Array.isArray(data.followUps) ? data.followUps : [];
  return (
    <div className="workflow-grid">
      <Card title="Waiting drafts">
        {suggestions.length ? (
          suggestions.map((x: Json) => (
            <div className="workflow-row" key={x.id}>
              <span>
                <strong>{x.title}</strong>
                <small>{x.status}</small>
              </span>
              <Link href={`/library/${x.id}`} className="secondary-button">
                Open
              </Link>
            </div>
          ))
        ) : (
          <p className="workflow-muted">No waiting drafts.</p>
        )}
      </Card>
      <Card title="Overdue follow-ups">
        {followUps.length ? (
          followUps.map((x: Json) => (
            <div className="workflow-row" key={x.id}>
              <span>
                <strong>{x.summary}</strong>
                <small>Due {x.dueAt}</small>
              </span>
              <span className="workflow-state">{x.state}</span>
            </div>
          ))
        ) : (
          <p className="workflow-muted">No overdue follow-ups.</p>
        )}
        <button
          type="button"
          className="secondary-button"
          onClick={() =>
            void save({ reviewedAt: new Date().toISOString() }, "reviewed")
          }
        >
          Mark digest reviewed
        </button>
      </Card>
    </div>
  );
}

function Recovery({ data }: { data: Json }) {
  const backups = Array.isArray(data.backups) ? data.backups : [];
  return (
    <div className="workflow-grid">
      <Card
        title="Verified backups"
        description="Only receipts with a checksum, verifier, and verification timestamp are shown."
      >
        {backups.length ? (
          backups.map((x: Json) => (
            <div className="workflow-row" key={x.id}>
              <span>
                <strong>{x.backupLabel}</strong>
                <small>
                  {new Date(x.capturedAt).toLocaleString()} · {x.verifier}
                </small>
              </span>
              <code>{x.checksum.slice(0, 12)}…</code>
            </div>
          ))
        ) : (
          <p className="workflow-muted">
            No verified backup receipt is recorded.
          </p>
        )}
      </Card>
      <Card title="Device-only captures">
        <p className="workflow-muted">
          Device-only outbox state is intentionally not presented as backed up.
          Reconnect the capture device to sync it before relying on recovery.
        </p>
        <Link className="secondary-button" href="/share">
          Open capture
        </Link>
      </Card>
    </div>
  );
}

function Presentation({
  save,
}: {
  data: Json;
  save: (p: Json, s?: string) => Promise<void>;
}) {
  const [enabled, setEnabled] = useState(false);
  const [maskNames, setMaskNames] = useState(true);
  const [maskSources, setMaskSources] = useState(true);
  const mask = (value: string) => (enabled && maskNames ? "••••••" : value);
  return (
    <div className="workflow-grid">
      <Card
        title="Preview before sharing"
        description="Navigation, status, and structure stay visible while personal values are masked."
      >
        <div
          className={
            enabled ? "presentation-preview masked" : "presentation-preview"
          }
        >
          <p className="eyebrow">This Week · {mask("Alex's workspace")}</p>
          <h2>{mask("Prepare the launch notes")}</h2>
          <p>
            {enabled && maskSources
              ? "Source excerpt hidden in presentation mode."
              : "A source excerpt remains readable only in private mode."}
          </p>
          <span className="workflow-state">Awaiting review</span>
        </div>
        <label className="check-row">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          Enable private presentation mask
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            checked={maskNames}
            onChange={(e) => setMaskNames(e.target.checked)}
          />
          Mask names
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            checked={maskSources}
            onChange={(e) => setMaskSources(e.target.checked)}
          />
          Mask source excerpts
        </label>
        <button
          type="button"
          className="primary-button"
          onClick={() =>
            void save({ enabled, maskNames, maskSources }, "enabled")
          }
        >
          Save presentation settings
        </button>
      </Card>
    </div>
  );
}
