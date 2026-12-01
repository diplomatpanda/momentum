"use client";

/* The compact workflow renderer intentionally accepts JSON-shaped API data. */
/* eslint-disable @typescript-eslint/no-explicit-any */

import Link from "next/link";
import { dueKeyForLocalTime } from "../lib/review-digest-time";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  renderWorkflowPromptParts,
  workflowPromptKeyForProductWorkflow,
  type WorkflowPrompt,
} from "../lib/prompt-template";
import {
  listCaptureOutbox,
  type CaptureOutboxRecord,
} from "../lib/capture-outbox";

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
  const [request] = useState(requestId);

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
    const ready = () => void load();
    if (kind === "review-digest")
      window.addEventListener("momentum:digest-ready", ready);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("momentum:digest-ready", ready);
    };
  }, [load, kind]);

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
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save.");
    }
  }

  const [title, subtitle] = titles[kind];
  const Container = kind === "presentation" ? "main" : "div";
  return (
    <Container className="product-workflow-shell" aria-busy={loading}>
      <div className="product-workflow-heading">
        <div>
          <h1>{title}</h1>
          <p>{subtitle}</p>
        </div>
        {kind !== "presentation" && (
          <Link className="quiet-link" href="/">
            Back to Hideout
          </Link>
        )}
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
      {kind !== "presentation" && <WorkflowAssist kind={kind} data={data} />}
      {kind === "weekly-closeout" && (
        <Closeout
          key={data.workflows?.[0]?.id ?? "loading"}
          data={data}
          save={save}
        />
      )}
      {kind === "work-session" && (
        <Session
          key={data.workflows?.[0]?.id ?? "loading"}
          data={data}
          save={save}
        />
      )}
      {kind === "handoff" && <Handoff data={data} save={save} />}
      {kind === "source-impact" && <SourceImpact data={data} save={save} />}
      {kind === "getting-started" && (
        <GettingStarted
          key={data.workflows?.[0]?.id ?? "loading"}
          data={data}
          save={save}
        />
      )}
      {kind === "outcomes" && <Outcomes data={data} save={save} />}
      {kind === "review-digest" && <Digest data={data} save={save} />}
      {kind === "recovery" && <Recovery data={data} />}
      {kind === "presentation" && <Presentation data={data} save={save} />}
    </Container>
  );
}

function WorkflowAssist({ kind, data }: { kind: Kind; data: Json }) {
  const promptKey = workflowPromptKeyForProductWorkflow(kind);
  const [prompt, setPrompt] = useState<WorkflowPrompt | null>(null);
  const [quests, setQuests] = useState<Json[]>([]);
  const [selectedQuestId, setSelectedQuestId] = useState("");
  const [preview, setPreview] = useState("");
  const [assignment, setAssignment] = useState<Json | null>(null);
  const [fingerprint, setFingerprint] = useState("");
  const [suggestionRunId, setSuggestionRunId] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!promptKey) return;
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
    void fetch("/api/quests", { cache: "no-store" })
      .then((response) => response.json())
      .then((body) => {
        const next = Array.isArray(body.quests)
          ? body.quests.filter(
              (entry: Json) =>
                typeof entry.id === "string" &&
                typeof entry.title === "string" &&
                Number.isSafeInteger(entry.version),
            )
          : [];
        setQuests(next);
        setSelectedQuestId((current) => current || String(next[0]?.id ?? ""));
      })
      .catch(() => setQuests([]));
  }, [promptKey]);
  if (!promptKey || !prompt) return null;
  async function previewSelectedQuest() {
    const quest = quests.find((entry) => entry.id === selectedQuestId);
    if (!quest) {
      setError(
        "Select an existing task before previewing an optional suggestion.",
      );
      return;
    }
    setError("");
    setPreview("");
    setAssignment(null);
    setFingerprint("");
    setSuggestionRunId("");
    const response = await fetch(
      `/api/quests/${encodeURIComponent(String(quest.id))}/runs/preflight`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selection: "auto",
          requestId: requestId(),
          questVersion: quest.version,
          goal: `${titles[kind][0]} suggestion for ${quest.title}.`,
          executionMode: "simulated",
          includeQuestNotes: true,
          workflowPromptKey: promptKey,
        }),
      },
    );
    const body = (await response.json()) as {
      assignment?: Json;
      preflight?: Json;
      error?: string;
    };
    if (!response.ok || !body.assignment || !body.preflight) {
      setError(
        body.error ?? "The selected task is not eligible for a suggestion.",
      );
      return;
    }
    const snapshot = body.preflight.scope?.workflowPrompt as
      | { key: string; version: number; body: string; source?: string }
      | undefined;
    if (!snapshot) {
      setError("The admitted prompt snapshot was missing.");
      return;
    }
    try {
      const scope = body.preflight.scope as Json;
      const approvedContext = String(
        scope.questNotes ?? "No additional task notes were approved.",
      );
      const parts = renderWorkflowPromptParts(snapshot.body, {
        context: approvedContext,
        week_start: String(data.weekStart ?? "current week"),
        project_name: String(quest.projectName ?? "Task project"),
        source_title: String(quest.sourceTitle ?? "Linked source"),
        session_minutes: "25",
        task_title: String(quest.title),
        goal: String(body.assignment.goal),
        companion_name: String(
          body.preflight.companion?.name ?? "Assigned companion",
        ),
        companion_role: String(
          body.preflight.companion?.role ?? "Workspace companion",
        ),
      });
      setPreview(
        `Task ${quest.title} · ${snapshot.key} v${snapshot.version}\n\n${parts.beforeContext}${approvedContext}${parts.afterContext}`,
      );
      setAssignment(body.assignment);
      setFingerprint(String(body.preflight.fingerprint ?? ""));
    } catch {
      setError("The admitted workflow prompt could not be rendered.");
    }
  }
  async function requestSuggestion() {
    const quest = quests.find((entry) => entry.id === selectedQuestId);
    if (!quest || !assignment || !fingerprint) return;
    const response = await fetch(
      `/api/quests/${encodeURIComponent(String(quest.id))}/runs`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...assignment,
          preflightFingerprint: fingerprint,
        }),
      },
    );
    const body = (await response.json()) as {
      run?: { id: string };
      error?: string;
    };
    if (!response.ok || !body.run) {
      setError(body.error ?? "The optional suggestion could not be queued.");
      return;
    }
    setSuggestionRunId(body.run.id);
    setError("");
  }
  return (
    <section
      className="workflow-assist"
      aria-label="Optional workflow assistant"
    >
      <div>
        <strong>Optional assistant suggestion</strong>
        <p className="workflow-muted">
          Select an existing task. Preview is read-only; queueing a suggestion
          requires this explicit owner action and uses the server admission
          checks.
        </p>
      </div>
      <label className="field-label">
        Existing task
        <select
          value={selectedQuestId}
          onChange={(event) => {
            setSelectedQuestId(event.target.value);
            setPreview("");
            setAssignment(null);
            setFingerprint("");
            setSuggestionRunId("");
          }}
        >
          <option value="">Choose a task</option>
          {quests.map((quest) => (
            <option key={quest.id} value={quest.id}>
              {quest.title}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className="secondary-button"
        onClick={() => void previewSelectedQuest()}
        disabled={!selectedQuestId}
      >
        Preview admitted suggestion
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
      {assignment && (
        <button
          type="button"
          className="primary-button"
          onClick={() => void requestSuggestion()}
        >
          Request optional suggestion
        </button>
      )}
      {suggestionRunId && (
        <p className="workflow-success" role="status">
          Suggestion queued for review.{" "}
          <Link href={`/runs/${suggestionRunId}`}>Open run</Link>
        </p>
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
  const saved = data.workflows?.find(
    (w: Json) => w.payload.weekStart === data.weekStart,
  );
  const [choices, setChoices] = useState<Record<string, string>>(
    saved?.payload.decisions ?? {},
  );
  const [approval, setApproval] = useState("");
  async function approve() {
    try {
      const date = new Date(data.weekStart + "T00:00:00Z");
      date.setUTCDate(date.getUTCDate() + 7);
      const path =
        "/api/weekly-shortlist?date=" + date.toISOString().slice(0, 10);
      const prior = await fetch(path, { cache: "no-store" });
      if (!prior.ok) throw new Error("Could not load the destination week.");
      const { week } = await prior.json();
      const items = week.items.map((x: Json) => ({ kind: x.kind, id: x.id }));
      for (const x of data.items ?? [])
        if (
          choices[x.id] === "carry" &&
          x.ready !== false &&
          !items.some((r: Json) => r.kind === "task" && r.id === x.id)
        )
          items.push({ kind: "task", id: x.id });
      const result = await fetch(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedVersion: week.version, items }),
      });
      if (!result.ok)
        throw new Error(
          result.status === 409
            ? "Next week changed. Review and approve again."
            : "Could not update next week.",
        );
      setApproval("Added the selected tasks to next week.");
    } catch (e) {
      setApproval(
        e instanceof Error ? e.message : "Could not update next week.",
      );
    }
  }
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
        <ul>
          {(data.items ?? [])
            .filter((x: Json) => choices[x.id] === "carry" && x.ready !== false)
            .map((x: Json) => (
              <li key={x.id}>{x.title}</li>
            ))}
        </ul>
        <button
          type="button"
          disabled={!Object.values(choices).includes("carry")}
          onClick={() => void approve()}
        >
          Approve and add to next week
        </button>
        <span role="status">{approval}</span>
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
        <option value="carry" disabled={item.ready === false}>
          {item.ready === false ? "Carry forward unavailable" : "Carry forward"}
        </option>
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
  const last = data.workflows?.[0];
  const [minutes, setMinutes] = useState<number>(last?.payload.minutes ?? 25);
  const [selected, setSelected] = useState<string[]>(
    last?.payload.taskIds ?? [],
  );
  const [started, setStarted] = useState(last?.status === "active");
  const [startedAt, setStartedAt] = useState<string | null>(
    last?.payload.startedAt ?? null,
  );
  const [stopped, setStopped] = useState<string | null>(
    last?.payload.stoppedAt ?? null,
  );
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!started) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [started]);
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
              const start = new Date().toISOString();
              setStartedAt(start);
              setStarted(true);
              setStopped(null);
              void save(
                {
                  minutes,
                  taskIds: selected,
                  startedAt: start,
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
                setStarted(false);
                setStopped(at);
                void save(
                  {
                    minutes,
                    taskIds: selected,
                    startedAt,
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
        {started && startedAt && now && (
          <p>
            Time remaining ·{" "}
            {Math.max(
              0,
              Math.ceil(
                (Date.parse(startedAt) + minutes * 60000 - now) / 60000,
              ),
            )}{" "}
            min
          </p>
        )}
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
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  const sources = (project?.sources ?? []).filter((s: Json) =>
    selectedSources.includes(s.id),
  );
  const packet = project
    ? [
        "# " + project.name,
        project.description ?? "",
        "Status: " + project.state,
        "Next action: " + (project.nextAction || "None recorded"),
        "Pending decisions: " + (decisions || "None recorded"),
        ...sources.map(
          (s: Json) =>
            "- " +
            s.title +
            " (v" +
            s.version +
            ") " +
            new URL(
              String(s.href || "/library/" + s.id),
              window.location.origin,
            ).href +
            (s.context ? "\n  Context: " + s.context : "") +
            (s.excerpt ? "\n  Note: " + s.excerpt : ""),
        ),
      ].join("\n\n")
    : "";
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
              sources,
              packet,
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
        {project?.sources?.length > 0 && (
          <fieldset>
            <legend>Include source references</legend>
            {project.sources.map((source: Json) => (
              <label key={source.id}>
                <input
                  type="checkbox"
                  checked={selectedSources.includes(source.id)}
                  onChange={(e) =>
                    setSelectedSources((all) =>
                      e.target.checked
                        ? [...all, source.id]
                        : all.filter((id) => id !== source.id),
                    )
                  }
                />
                <span>
                  {source.title} · v{source.version}
                  {source.context && <small> — {source.context}</small>}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {project && (
          <details>
            <summary>Review portable packet</summary>
            <pre>{packet}</pre>
            <button
              type="button"
              onClick={() => {
                const url = URL.createObjectURL(
                  new Blob([packet], { type: "text/markdown" }),
                );
                const link = document.createElement("a");
                link.href = url;
                link.download = "project-handoff.md";
                link.click();
                window.setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              Download Markdown
            </button>
          </details>
        )}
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
          {impact?.choices?.item?.userComment && (
            <p className="workflow-muted">
              Context: {String(impact.choices.item.userComment)}
            </p>
          )}
          {impact?.choices?.item?.originalUrl && (
            <p>
              <a
                href={String(impact.choices.item.originalUrl)}
                target="_blank"
                rel="noreferrer"
              >
                Open original source
              </a>
            </p>
          )}
          {links.map((x: Json) => (
            <label className="workflow-row" key={`${x.subjectType}-${x.id}`}>
              <span>
                <strong>{x.title}</strong>
                <small>
                  {x.subjectType}
                  {x.usedVersion && " · used version " + x.usedVersion}{" "}
                  {x.href && <Link href={x.href}>Open record</Link>}
                </small>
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
  data,
  save,
}: {
  data: Json;
  save: (p: Json, s?: string) => Promise<void>;
}) {
  const last = data.workflows?.[0];
  const [thought, setThought] = useState<string>(last?.payload.thought ?? "");
  const [captureRequestId] = useState<string>(
    () => last?.payload.captureRequestId ?? requestId(),
  );
  const step = Math.min(3, Number(last?.payload.step) || 1);
  const submit = (next: number, status: string) =>
    save(
      {
        thought,
        captureRequestId,
        step: next,
        ...(last?.payload.sourceId ? { sourceId: last.payload.sourceId } : {}),
        ...(last?.payload.taskId ? { taskId: last.payload.taskId } : {}),
      },
      status,
    );
  if (last?.status === "complete")
    return (
      <Card title="First workflow complete">
        <Link href={"/tasks/" + last.payload.taskId}>Open your task</Link> ·{" "}
        <Link href="/">See This Week</Link>
      </Card>
    );
  if (last?.status === "dismissed")
    return (
      <Card title="Guide paused">
        <button type="button" onClick={() => void submit(step, "in_progress")}>
          Resume guide
        </button>
      </Card>
    );
  return (
    <Card title={"Step " + step + " of 3"}>
      <ol>
        <li>Capture a thought</li>
        <li>Convert your capture to a task</li>
        <li>Add it to This Week</li>
      </ol>
      {step === 1 ? (
        <label>
          Your thought
          <textarea
            value={thought}
            onChange={(e) => setThought(e.target.value)}
          />
        </label>
      ) : (
        <p>{thought}</p>
      )}
      <button
        type="button"
        disabled={!thought.trim()}
        onClick={() =>
          void submit(
            Math.min(step + 1, 3),
            step === 3 ? "complete" : "in_progress",
          )
        }
      >
        {step === 1
          ? "Save to Scratch"
          : step === 2
            ? "Convert to task"
            : "Add task to This Week"}
      </button>
      <button type="button" onClick={() => void submit(step, "dismissed")}>
        Pause guide
      </button>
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
  const summaryData =
    data.summary && typeof data.summary === "object" ? data.summary : {};
  const summary = Array.isArray(summaryData.summary) ? summaryData.summary : [];
  const autoOptIn = summaryData.autoOptIn === true;
  const [reason, setReason] = useState("");
  const [useForAuto, setUseForAuto] = useState(autoOptIn);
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
          Auto routing uses this feedback only after you explicitly opt in.
        </p>
        <label className="check-row">
          <input
            type="checkbox"
            checked={useForAuto}
            onChange={(event) => setUseForAuto(event.target.checked)}
          />
          Allow Auto to use this reviewed outcome pattern
        </label>
        <button
          type="button"
          className="secondary-button"
          onClick={() => void save({ reason, useForAuto }, "recorded")}
        >
          Save Auto preference
        </button>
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
  const saved = Array.isArray(data.workflows)
    ? data.workflows[0]?.payload
    : null;
  const [view, setView] = useState<"live" | "collected">("live");
  const collection = data.digestCollection ?? saved?.digestCollection;
  const source = view === "collected" && collection ? collection : data;
  const suggestions = Array.isArray(source.suggestions)
    ? source.suggestions
    : [];
  const followUps = Array.isArray(source.followUps) ? source.followUps : [];
  const decisions = Array.isArray(source.decisions) ? source.decisions : [];
  const [scheduleEnabled, setScheduleEnabled] = useState(
    saved?.schedule?.enabled === true,
  );
  const [scheduleTime, setScheduleTime] = useState(
    typeof saved?.schedule?.time === "string" ? saved.schedule.time : "08:00",
  );
  const [clock, setClock] = useState(0);
  const dueKey = dueKeyForLocalTime(scheduleTime, clock);
  const due = scheduleEnabled && dueKey && saved?.digestDueKey !== dueKey;
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const local = JSON.parse(
          window.localStorage.getItem("momentum:review-digest-schedule") ??
            "null",
        );
        if (local && typeof local === "object") {
          if (typeof local.enabled === "boolean")
            setScheduleEnabled(local.enabled);
          if (typeof local.time === "string") setScheduleTime(local.time);
        }
      } catch {
        // A local schedule is optional and never blocks digest access.
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    const update = () => setClock(Date.now());
    update();
    const timer = window.setInterval(update, 15_000);
    return () => window.clearInterval(timer);
  }, []);
  function saveSchedule() {
    const schedule = { enabled: scheduleEnabled, time: scheduleTime };
    try {
      window.localStorage.setItem(
        "momentum:review-digest-schedule",
        JSON.stringify(schedule),
      );
    } catch {
      // Persisting the server workflow remains the durable review record.
    }
    void save({ schedule }, "scheduled").then(() =>
      window.dispatchEvent(new Event("momentum:digest-schedule")),
    );
  }
  return (
    <div className="workflow-grid">
      {collection && (
        <label>
          Digest view
          <select
            value={view}
            onChange={(e) =>
              setView(e.target.value === "collected" ? "collected" : "live")
            }
          >
            <option value="live">Waiting now</option>
            <option value="collected">
              Collected {new Date(collection.collectedAt).toLocaleString()}
            </option>
          </select>
        </label>
      )}
      <Card title="Waiting drafts">
        {suggestions.length ? (
          suggestions.map((x: Json) => (
            <div className="workflow-row" key={x.id}>
              <span>
                <strong>{x.title}</strong>
                <small>{x.status}</small>
              </span>
              <Link
                href={
                  x.itemId
                    ? "/library/" +
                      encodeURIComponent(x.itemId) +
                      "#suggestions"
                    : "/library"
                }
                className="secondary-button"
              >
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
              <Link
                href={
                  x.personId
                    ? "/library?view=people&person=" +
                      encodeURIComponent(x.personId) +
                      "#interaction-" +
                      encodeURIComponent(x.id)
                    : "/library?view=people"
                }
                className="secondary-button"
              >
                Open
              </Link>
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
        <label className="check-row">
          <input
            type="checkbox"
            checked={scheduleEnabled}
            onChange={(event) => setScheduleEnabled(event.target.checked)}
          />
          Keep a local digest reminder on this device
        </label>
        <label className="field-label">
          Reminder time
          <input
            type="time"
            value={scheduleTime}
            onChange={(event) => setScheduleTime(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="secondary-button"
          onClick={saveSchedule}
        >
          Save local schedule
        </button>
      </Card>
      <Card title="Unresolved decisions">
        {decisions.length ? (
          decisions.map((x: Json) => (
            <div className="workflow-row" key={x.id}>
              <span>
                <strong>{x.summary}</strong>
                <small>{x.createdAt}</small>
              </span>
              <Link
                href={"/runs/" + encodeURIComponent(x.id)}
                className="secondary-button"
              >
                Review
              </Link>
            </div>
          ))
        ) : (
          <p className="workflow-muted">No unresolved decisions.</p>
        )}
      </Card>
      <Card
        title="Local digest schedule"
        description="When this page is open, the chosen local time creates one durable collection for that due time."
      >
        {due ? (
          <p className="workflow-success" role="status">
            Your digest is due for {dueKey}.
          </p>
        ) : saved?.digestDueKey ? (
          <p className="workflow-muted" role="status">
            Last collected due digest: {String(saved.digestDueKey)}.
          </p>
        ) : (
          <p className="workflow-muted">No digest is due yet.</p>
        )}
        <button
          type="button"
          className="primary-button"
          disabled={!due || !dueKey}
          onClick={() =>
            dueKey &&
            void save(
              {
                schedule: { enabled: scheduleEnabled, time: scheduleTime },
                dueKey,
              },
              "collected",
            )
          }
        >
          Collect this due digest
        </button>
      </Card>
    </div>
  );
}

function Recovery({ data }: { data: Json }) {
  const backups = Array.isArray(data.backups) ? data.backups : [];
  const [outbox, setOutbox] = useState<CaptureOutboxRecord[]>([]);
  const [outboxLoading, setOutboxLoading] = useState(true);
  const loadOutbox = useCallback(async () => {
    setOutboxLoading(true);
    try {
      setOutbox(await listCaptureOutbox());
    } catch {
      setOutbox([]);
    } finally {
      setOutboxLoading(false);
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void loadOutbox(), 0);
    return () => window.clearTimeout(timer);
  }, [loadOutbox]);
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
                  Verified{" "}
                  {new Date(x.verifiedAt ?? x.capturedAt).toLocaleString()}
                  {x.restoredAt && (
                    <>
                      {" "}
                      · Restore drill passed{" "}
                      {new Date(x.restoredAt).toLocaleString()}
                    </>
                  )}
                  {x.included &&
                    Object.entries(x.included)
                      .filter(
                        ([, count]) => typeof count === "number" && count > 0,
                      )
                      .map(([kind, count]) => (
                        <span key={kind}>
                          {" "}
                          · {String(count)} {kind.replaceAll("_", " ")}
                        </span>
                      ))}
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
        {outboxLoading ? (
          <p className="workflow-muted" role="status">
            Reading this device&apos;s capture outbox…
          </p>
        ) : outbox.length ? (
          <>
            <p className="workflow-muted">
              {outbox.length} capture{outbox.length === 1 ? "" : "s"} remain on
              this device and are not backed up.
            </p>
            <ul className="workflow-list">
              {outbox.slice(0, 10).map((record) => (
                <li className="workflow-list-item" key={record.requestId}>
                  <span>Capture {record.requestId.slice(0, 8)}…</span>
                  <span className="workflow-state">{record.status}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="workflow-muted">
            This device has no queued capture receipts.
          </p>
        )}
        <button
          type="button"
          className="secondary-button"
          onClick={() => void loadOutbox()}
        >
          Refresh device state
        </button>
        <Link className="secondary-button" href="/share">
          Open capture
        </Link>
      </Card>
    </div>
  );
}

function Presentation({
  data,
  save,
}: {
  data: Json;
  save: (p: Json, s?: string) => Promise<void>;
}) {
  const sections = Array.isArray(data.sections) ? data.sections : [];
  const navigation = Array.isArray(data.navigation)
    ? data.navigation.filter((item: Json) =>
        ["#this-week", "#tasks", "#library", "#review"].includes(item.href),
      )
    : [];
  const [enabled, setEnabled] = useState(true);
  return (
    <div className="workflow-grid">
      <Card
        title="Private presentation mode"
        description="This preview is built from live workspace counts. It never includes titles, people, source text, or provider details."
      >
        <nav
          aria-label="Presentation workspace navigation"
          className="choice-row"
        >
          {navigation.map((item: Json) => (
            <Link
              className="choice"
              href={String(item.href)}
              key={String(item.href)}
            >
              {String(item.label)}
            </Link>
          ))}
        </nav>
        {sections.map((section: Json) => (
          <section
            className={
              enabled ? "presentation-preview masked" : "presentation-preview"
            }
            key={String(section.key)}
            id={String(section.key)}
            tabIndex={-1}
          >
            <p className="eyebrow">{String(section.label)}</p>
            {Array.isArray(section.statuses) && section.statuses.length ? (
              <div
                className="choice-row"
                aria-label={`${String(section.label)} statuses`}
              >
                {section.statuses.map((status: Json) => (
                  <span className="workflow-state" key={String(status.status)}>
                    {String(status.status)} · {Number(status.count)}
                  </span>
                ))}
              </div>
            ) : (
              <p className="workflow-muted">No records in this section.</p>
            )}
          </section>
        ))}
        <label className="check-row">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          Keep privacy masking enabled
        </label>
        <div className="workflow-actions">
          <button
            type="button"
            className="primary-button"
            onClick={() => void save({ enabled }, "enabled")}
          >
            Save presentation mode
          </button>
          <Link className="secondary-button" href="/">
            Exit presentation
          </Link>
        </div>
      </Card>
    </div>
  );
}
