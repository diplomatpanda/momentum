"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { WorkflowPrompt, WorkflowPromptKey } from "../lib/prompt-template";
import {
  DEFAULT_WORKFLOW_PROMPTS,
  renderWorkflowPromptParts,
  workflowPromptError,
  workflowPromptTokenIssues,
} from "../lib/prompt-template";

type Companion = { id: string; name: string };
const labels: Record<WorkflowPromptKey, string> = {
  "quest-assignment": "Task delegation",
  "movement-guide": "Movement Guide",
  "movement-briefing": "Movement Briefing",
  "movement-coordinator": "Movement Coordinator",
  "review-answer": "Imported review answer",
  "review-follow-up": "Review follow-up",
  "library-enrichment": "Library enrichment",
  "weekly-closeout": "Weekly closeout",
  "project-handoff": "Project handoff",
  "source-impact": "Source impact",
  "work-session": "Focused work session",
  "task-preview": "Task preview",
};

export function WorkflowPromptCatalog({
  initialPrompts,
  companions,
  initialCompanionId = "",
}: {
  initialPrompts: WorkflowPrompt[];
  companions: Companion[];
  initialCompanionId?: string;
}) {
  const [selectedKey, setSelectedKey] = useState<WorkflowPromptKey>(
    initialCompanionId ? "quest-assignment" : "movement-guide",
  );
  const [companionId, setCompanionId] = useState(initialCompanionId);
  const [prompts, setPrompts] = useState(initialPrompts);
  const prompt = useMemo(
    () =>
      prompts.find((entry) => entry.key === selectedKey) ?? initialPrompts[0],
    [prompts, selectedKey, initialPrompts],
  );
  const [draft, setDraft] = useState(prompt?.body ?? "");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [history, setHistory] = useState<
    Array<{
      version: number;
      body: string;
      action: string;
      createdAt: string;
      runIds?: string[];
    }>
  >([]);
  const [tasks, setTasks] = useState<
    Array<{
      id: string;
      title: string;
      version: number;
      status: string;
      notes?: string;
    }>
  >([]);
  const [taskId, setTaskId] = useState("");
  const [taskPreview, setTaskPreview] = useState("");
  const [realAssignment, setRealAssignment] = useState<{
    taskId: string;
    assignment: Record<string, unknown>;
    fingerprint: string;
  } | null>(null);
  const [suggestionRunId, setSuggestionRunId] = useState("");
  const [recoveredDraft, setRecoveredDraft] = useState(false);
  const promptInput = useRef<HTMLTextAreaElement>(null);

  async function loadScope(nextCompanionId: string) {
    setCompanionId(nextCompanionId);
    const query = nextCompanionId
      ? `?companionId=${encodeURIComponent(nextCompanionId)}`
      : "";
    const response = await fetch(`/api/prompts${query}`, { cache: "no-store" });
    if (!response.ok) return;
    const body = (await response.json()) as { prompts: WorkflowPrompt[] };
    setPrompts(body.prompts);
    const next = body.prompts.find((entry) => entry.key === selectedKey);
    if (next) setDraft(next.body);
  }

  function chooseKey(nextKey: WorkflowPromptKey) {
    setSelectedKey(nextKey);
    const next = prompts.find((entry) => entry.key === nextKey);
    setDraft(next?.body ?? DEFAULT_WORKFLOW_PROMPTS[nextKey]);
    setNotice("");
    setError("");
    setRecoveredDraft(false);
  }

  const draftStorageKey = `momentum:workflow-prompt-draft:${selectedKey}:${companionId || "owner"}:v${prompt?.version ?? "new"}`;
  const savedPromptBody = prompt?.body;
  useEffect(() => {
    if (!savedPromptBody) return;
    if (draft === savedPromptBody)
      window.localStorage.removeItem(draftStorageKey);
    else window.localStorage.setItem(draftStorageKey, draft);
  }, [draft, draftStorageKey, savedPromptBody]);

  function recoverLocalDraft() {
    const saved = window.localStorage.getItem(draftStorageKey);
    if (!saved || saved === prompt?.body) {
      setError("No unpublished draft exists for this prompt version.");
      return;
    }
    setDraft(saved);
    setRecoveredDraft(true);
    setError("");
  }

  useEffect(() => {
    if (selectedKey !== "task-preview" && selectedKey !== "quest-assignment")
      return;
    void fetch("/api/quests", { cache: "no-store" })
      .then((response) => response.json())
      .then((body) => {
        const next = Array.isArray(body.quests)
          ? body.quests.filter(
              (entry: Record<string, unknown>) =>
                typeof entry.id === "string" &&
                typeof entry.title === "string" &&
                Number.isSafeInteger(entry.version),
            )
          : [];
        setTasks(
          next as Array<{
            id: string;
            title: string;
            version: number;
            status: string;
            notes?: string;
          }>,
        );
        if (next[0]) setTaskId((current) => current || String(next[0].id));
      })
      .catch(() => setTasks([]));
  }, [selectedKey]);

  async function previewRealTask() {
    const task = tasks.find((entry) => entry.id === taskId);
    if (!task) return setError("Select a real task first.");
    if (selectedKey === "quest-assignment") {
      const problem = workflowPromptError(selectedKey, draft);
      if (problem) return setError(problem);
      const goal = task.title;
      const companion = companions.find(({ id }) => id === companionId);
      const parts = renderWorkflowPromptParts(draft, {
        quest_title: task.title,
        goal,
        companion_name: companion?.name ?? "Companion",
        companion_role: "Workspace helper",
      });
      const context = JSON.stringify(
        { goal, task: task.title, notes: task.notes ?? "" },
        null,
        2,
      );
      setTaskPreview(parts.beforeContext + context + parts.afterContext);
      setError("");
      return;
    }
    const response = await fetch(`/api/quests/${task.id}/runs/preflight`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        selection: "auto",
        requestId: crypto.randomUUID(),
        questVersion: task.version,
        goal: `Preview a bounded draft for ${task.title}.`,
        executionMode: "simulated",
      }),
    });
    const body = (await response.json()) as {
      assignment?: Record<string, unknown>;
      preflight?: {
        fingerprint?: string;
        scope?: {
          workflowPrompt?: { key: string; version: number; body: string };
        };
        destination?: { reason?: string };
      };
      error?: string;
    };
    if (!response.ok || !body.preflight)
      return setError(
        body.error ??
          body.preflight?.destination?.reason ??
          "The real task preview is unavailable.",
      );
    const snapshot = body.preflight.scope?.workflowPrompt;
    setTaskPreview(
      snapshot
        ? `Task ${task.title} · ${snapshot.key} v${snapshot.version}\n${snapshot.body}`
        : `Task ${task.title} is eligible for preview.`,
    );
    if (body.assignment && body.preflight.fingerprint)
      setRealAssignment({
        taskId: task.id,
        assignment: body.assignment,
        fingerprint: body.preflight.fingerprint,
      });
    setError("");
  }

  async function requestSuggestion() {
    if (!realAssignment) return;
    const response = await fetch(`/api/quests/${realAssignment.taskId}/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...realAssignment.assignment,
        preflightFingerprint: realAssignment.fingerprint,
      }),
    });
    const body = (await response.json()) as {
      run?: { id: string };
      error?: string;
    };
    if (!response.ok || !body.run)
      return setError(
        body.error ?? "The optional suggestion could not be queued.",
      );
    setSuggestionRunId(body.run.id);
    setNotice(`Suggestion queued. Review it in Runs.`);
    setError("");
  }

  async function save() {
    if (!prompt) return;
    const validation = workflowPromptError(selectedKey, draft);
    if (validation) {
      const issue = workflowPromptTokenIssues(selectedKey, draft)[0];
      setError(validation);
      if (issue && promptInput.current) {
        promptInput.current.focus();
        promptInput.current.setSelectionRange(
          issue.index,
          Math.min(draft.length, issue.index + issue.token.length),
        );
      }
      return;
    }
    setError("");
    const response = await fetch("/api/prompts", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: selectedKey,
        companionId: companionId || null,
        version: prompt.version,
        body: draft,
      }),
    });
    const body = (await response.json()) as {
      prompt?: WorkflowPrompt;
      error?: string;
    };
    if (!response.ok || !body.prompt)
      return setError(body.error ?? "Prompt could not be saved.");
    setPrompts((current) =>
      current.map((entry) =>
        entry.key === selectedKey ? body.prompt! : entry,
      ),
    );
    setDraft(body.prompt.body);
    setNotice("Prompt saved.");
  }

  async function reset(inherit = false) {
    if (!prompt) return;
    const response = await fetch("/api/prompts", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: selectedKey,
        companionId: companionId || null,
        version: prompt.version,
        reset: !inherit,
        inherit,
      }),
    });
    const body = (await response.json()) as {
      prompt?: WorkflowPrompt;
      error?: string;
    };
    if (!response.ok || !body.prompt)
      return setError(body.error ?? "Prompt could not be restored.");
    setPrompts((current) =>
      current.map((entry) =>
        entry.key === selectedKey ? body.prompt! : entry,
      ),
    );
    setDraft(body.prompt.body);
    setNotice(
      inherit
        ? "Companion now inherits the owner prompt."
        : "Default prompt restored.",
    );
  }

  async function loadHistory() {
    const query = companionId
      ? `?companionId=${encodeURIComponent(companionId)}`
      : "";
    const response = await fetch(
      `/api/prompts/${selectedKey}/history${query}`,
      { cache: "no-store" },
    );
    if (!response.ok) return setError("Prompt history is unavailable.");
    const body = (await response.json()) as { history?: typeof history };
    setHistory(body.history ?? []);
  }

  async function restoreVersion(version: number) {
    if (!prompt) return;
    const response = await fetch("/api/prompts", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: selectedKey,
        companionId: companionId || null,
        version: prompt.version,
        historyVersion: version,
      }),
    });
    const body = (await response.json()) as {
      prompt?: WorkflowPrompt;
      error?: string;
    };
    if (!response.ok || !body.prompt)
      return setError(body.error ?? "Prompt could not be restored.");
    setPrompts((current) =>
      current.map((entry) =>
        entry.key === selectedKey ? body.prompt! : entry,
      ),
    );
    setDraft(body.prompt.body);
    setNotice(`Restored version ${version}.`);
  }

  const preview = (() => {
    try {
      const parts = renderWorkflowPromptParts(draft, {
        question: "What should happen next?",
        goal: "What should happen next?",
        item_title: "Sample Library item",
        quest_title: "Sample task",
        companion_name: "Companion",
        companion_role: "Workspace helper",
      });
      return `${parts.beforeContext}[approved context preview]${parts.afterContext}`;
    } catch {
      return draft;
    }
  })();
  const diff =
    draft === prompt?.body
      ? []
      : Array.from(
          {
            length: Math.max(
              draft.split("\n").length,
              prompt?.body.split("\n").length ?? 0,
            ),
          },
          (_, index) => {
            const before = prompt?.body.split("\n")[index] ?? "";
            const after = draft.split("\n")[index] ?? "";
            return before === after
              ? { type: "same", text: before }
              : { type: "remove", text: before };
          },
        ).flatMap((entry, index) => {
          const after = draft.split("\n")[index] ?? "";
          return entry.type === "same"
            ? [entry]
            : [
                { type: "remove", text: entry.text },
                { type: "add", text: after },
              ];
        });

  if (!prompt) return null;
  return (
    <section
      className="panel prompt-catalog"
      aria-labelledby="workflow-prompt-title"
    >
      <div className="form-grid">
        <label>
          Workflow
          <select
            value={selectedKey}
            onChange={(event) =>
              chooseKey(event.target.value as WorkflowPromptKey)
            }
          >
            {(Object.keys(labels) as WorkflowPromptKey[])
              .filter((key) =>
                initialCompanionId
                  ? key === "quest-assignment"
                  : key !== "quest-assignment",
              )
              .map((key) => (
                <option key={key} value={key}>
                  {labels[key]}
                </option>
              ))}
          </select>
        </label>
        {(selectedKey === "task-preview" ||
          selectedKey === "quest-assignment") && (
          <label>
            Real task
            <select
              value={taskId}
              onChange={(event) => setTaskId(event.target.value)}
            >
              <option value="">Select a task…</option>
              {tasks.map((task) => (
                <option key={task.id} value={task.id}>
                  {task.title} · v{task.version}
                </option>
              ))}
            </select>
          </label>
        )}
        {!initialCompanionId && (
          <label>
            Companion override
            <select
              value={companionId}
              onChange={(event) => void loadScope(event.target.value)}
            >
              <option value="">Owner default</option>
              {companions.map((companion) => (
                <option key={companion.id} value={companion.id}>
                  {companion.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <h2 id="workflow-prompt-title">{labels[selectedKey]}</h2>
      <p className="form-note">
        {prompt.source === "owner"
          ? "Using the owner default."
          : "Companion-specific override."}
      </p>
      {recoveredDraft && (
        <p className="form-note" role="status">
          Recovered an unpublished local draft for this workflow.
        </p>
      )}
      <button className="text-button" type="button" onClick={recoverLocalDraft}>
        Recover local draft
      </button>
      <label htmlFor="workflow-prompt-body">Prompt template</label>
      <textarea
        id="workflow-prompt-body"
        ref={promptInput}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        rows={10}
      />
      <div
        className="prompt-token-highlight"
        aria-label="Template token highlighting"
      >
        {draft.split(/({{[^}]*}}|{{[^}]*$)/g).map((part, index) => {
          const issue = workflowPromptTokenIssues(selectedKey, draft).find(
            (entry) => entry.token === part,
          );
          return issue ? (
            <mark key={`${part}-${index}`} title={issue.message}>
              {part}
            </mark>
          ) : (
            <span key={`${part}-${index}`}>{part}</span>
          );
        })}
      </div>
      <details className="prompt-preview">
        <summary>Preview with safe sample values</summary>
        <pre>{preview}</pre>
      </details>
      {diff.length > 0 && (
        <details className="prompt-diff" open>
          <summary>Changes before publish</summary>
          <pre>
            {diff.map((entry, index) => (
              <span
                className={`prompt-diff-${entry.type}`}
                key={`${entry.type}-${index}`}
              >
                {entry.type === "add"
                  ? "+ "
                  : entry.type === "remove"
                    ? "- "
                    : "  "}
                {entry.text}
                {"\n"}
              </span>
            ))}
          </pre>
        </details>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="form-note" role="status">
          {notice}
        </p>
      )}
      <div className="prompt-actions">
        <button
          className="primary-button"
          type="button"
          onClick={() => void save()}
          disabled={draft === prompt.body}
        >
          Save prompt
        </button>
        <button
          className="secondary-button"
          type="button"
          onClick={() => void reset(false)}
        >
          Restore default
        </button>
        {companionId && (
          <button
            className="secondary-button"
            type="button"
            onClick={() => void reset(true)}
          >
            Use owner default
          </button>
        )}
        <button
          className="secondary-button"
          type="button"
          onClick={() => void loadHistory()}
        >
          Show history
        </button>
        {(selectedKey === "task-preview" ||
          selectedKey === "quest-assignment") && (
          <button
            className="secondary-button"
            type="button"
            onClick={() => void previewRealTask()}
          >
            Preview selected real task
          </button>
        )}
        {selectedKey === "task-preview" && realAssignment && (
          <button
            className="primary-button"
            type="button"
            onClick={() => void requestSuggestion()}
          >
            Request optional suggestion
          </button>
        )}
      </div>
      {taskPreview && (
        <pre
          className="workflow-prompt-preview"
          aria-label="Selected task preview"
        >
          {taskPreview}
        </pre>
      )}
      {suggestionRunId && (
        <p className="form-note">
          <Link href={`/runs/${suggestionRunId}`}>
            Open this suggestion in Runs
          </Link>
        </p>
      )}
      {history.length > 0 && (
        <div className="prompt-history" aria-label="Prompt history">
          <h3>Saved versions</h3>
          {history.map((entry) => (
            <div
              className="prompt-history-row"
              key={`${entry.version}-${entry.createdAt}`}
            >
              <span>
                v{entry.version} · {entry.action}
              </span>
              {entry.runIds?.map((runId) => (
                <Link
                  className="text-button"
                  href={`/runs/${runId}`}
                  key={runId}
                >
                  Run {runId.slice(0, 8)}
                </Link>
              ))}
              <button
                className="text-button"
                type="button"
                onClick={() => void restoreVersion(entry.version)}
              >
                Restore
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
