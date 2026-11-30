"use client";

import { useMemo, useState } from "react";
import type { WorkflowPrompt, WorkflowPromptKey } from "../lib/prompt-template";
import {
  DEFAULT_WORKFLOW_PROMPTS,
  renderWorkflowPromptParts,
  workflowPromptError,
} from "../lib/prompt-template";

type Companion = { id: string; name: string };
const labels: Record<WorkflowPromptKey, string> = {
  "quest-assignment": "Quest assignment",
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
}: {
  initialPrompts: WorkflowPrompt[];
  companions: Companion[];
}) {
  const [selectedKey, setSelectedKey] =
    useState<WorkflowPromptKey>("movement-guide");
  const [companionId, setCompanionId] = useState("");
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
    Array<{ version: number; body: string; action: string; createdAt: string }>
  >([]);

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
  }

  async function save() {
    if (!prompt) return;
    const validation = workflowPromptError(selectedKey, draft);
    if (validation) return setError(validation);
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
              .filter((key) => key !== "quest-assignment")
              .map((key) => (
                <option key={key} value={key}>
                  {labels[key]}
                </option>
              ))}
          </select>
        </label>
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
      </div>
      <h2 id="workflow-prompt-title">{labels[selectedKey]}</h2>
      <p className="form-note">
        {prompt.source === "owner"
          ? "Using the owner default."
          : "Companion-specific override."}
      </p>
      <label htmlFor="workflow-prompt-body">Prompt template</label>
      <textarea
        id="workflow-prompt-body"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        rows={10}
      />
      <details className="prompt-preview">
        <summary>Preview with safe sample values</summary>
        <pre>{preview}</pre>
      </details>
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
      </div>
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
