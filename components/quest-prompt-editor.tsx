"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import {
  DEFAULT_QUEST_ASSIGNMENT_PROMPT,
  QUEST_ASSIGNMENT_VARIABLES,
  renderQuestAssignmentPromptParts,
  questAssignmentPromptError,
  type QuestAssignmentPrompt,
} from "../lib/prompt-template";

const promptUrl = "/api/prompts/quest-assignment";
const observeHydration = () => () => {};
const descriptions = {
  context:
    "Required task details, attached Library excerpts, and revision context.",
  quest_title: "The task title.",
  goal: "The requested result.",
  companion_name: "The Generalist agent’s name.",
  companion_role: "The Generalist agent’s role.",
};

const previewValues: Record<string, string> = {
  context: "[source 1] Garden planning notes\n[source 2] Supply list",
  quest_title: "Draft the supply checklist",
  goal: "Prepare a concise supply list for the planting day.",
  companion_name: "Generalist",
  companion_role: "OpenCode Go generalist",
};

function renderPreview(body: string) {
  try {
    const { beforeContext, afterContext } = renderQuestAssignmentPromptParts(
      body,
      {
        quest_title: previewValues.quest_title,
        goal: previewValues.goal,
        companion_name: previewValues.companion_name,
        companion_role: previewValues.companion_role,
      },
    );
    return `${beforeContext}${previewValues.context}${afterContext}`;
  } catch {
    return body;
  }
}

export function QuestPromptEditor({
  initialPrompt,
}: {
  initialPrompt: QuestAssignmentPrompt;
}) {
  const ready = useSyncExternalStore(
    observeHydration,
    () => true,
    () => false,
  );
  const [saved, setSaved] = useState(initialPrompt);
  const [draft, setDraft] = useState(initialPrompt.body);
  const [pending, setPending] = useState(false);
  const [stale, setStale] = useState(false);
  const [latest, setLatest] = useState<QuestAssignmentPrompt | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [restoreRequested, setRestoreRequested] = useState(false);
  const promptInput = useRef<HTMLTextAreaElement>(null);

  function insertVariable(variable: string) {
    const token = `{{${variable}}}`;
    const input = promptInput.current;
    if (!input) {
      setDraft(
        (current) => `${current}${current.endsWith("\n") ? "" : "\n"}${token}`,
      );
      return;
    }
    const start = input.selectionStart;
    const end = input.selectionEnd;
    setDraft(
      (current) => `${current.slice(0, start)}${token}${current.slice(end)}`,
    );
    requestAnimationFrame(() => {
      input.focus();
      const cursor = start + token.length;
      input.setSelectionRange(cursor, cursor);
    });
  }
  const validationError = draft.trim()
    ? questAssignmentPromptError(draft)
    : "Prompt is required.";

  async function readLatest() {
    const response = await fetch(promptUrl, { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load the saved prompt.");
    const { prompt } = (await response.json()) as {
      prompt: QuestAssignmentPrompt;
    };
    setLatest(prompt);
  }

  async function loadLatest() {
    setPending(true);
    setError("");
    try {
      await readLatest();
    } catch {
      setError("Could not load the saved prompt. Try again.");
    } finally {
      setPending(false);
    }
  }

  async function save(reset: boolean) {
    if (pending || stale) return;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(promptUrl, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          version: saved.version,
          ...(reset ? { reset } : { body: draft }),
        }),
      });
      if (response.status === 409) {
        setStale(true);
        await readLatest();
        return;
      }
      const result = (await response.json()) as {
        prompt?: QuestAssignmentPrompt;
        error?: string;
      };
      if (!response.ok || !result.prompt)
        throw new Error(result.error || "Could not save the prompt.");
      setSaved(result.prompt);
      setDraft(result.prompt.body);
      setNotice(reset ? "Default prompt restored." : "Prompt saved.");
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not save the prompt.",
      );
    } finally {
      setPending(false);
    }
  }

  function acceptLatest(keepDraft: boolean) {
    if (!latest) return;
    setSaved(latest);
    if (!keepDraft) setDraft(latest.body);
    setStale(false);
    setLatest(null);
    setError("");
  }

  return (
    <section
      className="panel prompt-panel"
      aria-labelledby="quest-prompt-heading"
    >
      <h2 id="quest-prompt-heading">Task delegation prompt</h2>
      <p className="screen-description" id="quest-prompt-description">
        Changes apply to future task delegations handled by the Generalist.
      </p>
      <form
        className="workspace-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save(false);
        }}
      >
        <label htmlFor="quest-prompt-template">Prompt template</label>
        <textarea
          id="quest-prompt-template"
          ref={promptInput}
          aria-describedby="quest-prompt-description quest-prompt-variables"
          rows={8}
          value={draft}
          disabled={!ready || pending}
          onChange={(event) => {
            setDraft(event.target.value);
            setError("");
            setNotice("");
          }}
          required
          spellCheck={false}
        />
        <section
          className="prompt-preview"
          aria-labelledby="prompt-preview-heading"
        >
          <div className="prompt-preview-heading">
            <h3 id="prompt-preview-heading">Preview with sample values</h3>
            <span className="form-note">Future assignment only</span>
          </div>
          <pre role="region" aria-label="Rendered prompt" tabIndex={0}>
            {renderPreview(draft)}
          </pre>
        </section>
        <details className="prompt-variables">
          <summary id="quest-prompt-variables">Template variables</summary>
          <dl>
            {QUEST_ASSIGNMENT_VARIABLES.map((variable) => (
              <div key={variable}>
                <dt>
                  <code>{`{{${variable}}}`}</code>
                  <button
                    className="link-button"
                    type="button"
                    onClick={() => insertVariable(variable)}
                    disabled={!ready || pending}
                  >
                    Insert
                  </button>
                </dt>
                <dd>{descriptions[variable]}</dd>
              </div>
            ))}
          </dl>
        </details>
        {stale && (
          <div className="prompt-conflict">
            <p role="alert">
              The saved prompt changed. Your draft is still here.
            </p>
            {latest ? (
              <>
                <h3>Latest saved prompt</h3>
                <pre
                  role="region"
                  aria-label="Latest saved prompt"
                  tabIndex={0}
                >
                  {latest.body}
                </pre>
                <div className="prompt-actions">
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => acceptLatest(true)}
                  >
                    Keep editing my draft
                  </button>
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => acceptLatest(false)}
                  >
                    Use saved prompt
                  </button>
                </div>
              </>
            ) : (
              <button
                className="secondary-button"
                type="button"
                onClick={() => void loadLatest()}
                disabled={pending}
              >
                Load saved prompt
              </button>
            )}
          </div>
        )}
        {restoreRequested && (
          <section
            className="prompt-conflict"
            aria-labelledby="restore-prompt-title"
          >
            <h3 id="restore-prompt-title">Restore the default prompt?</h3>
            <p>
              Your current draft will be replaced. Compare both versions before
              confirming.
            </p>
            <div className="prompt-restore-comparison">
              <div>
                <strong>Current saved prompt</strong>
                <pre>{saved.body}</pre>
              </div>
              <div>
                <strong>Default prompt</strong>
                <pre>{DEFAULT_QUEST_ASSIGNMENT_PROMPT}</pre>
              </div>
            </div>
            <div className="prompt-actions">
              <button
                className="secondary-button"
                type="button"
                onClick={() => setRestoreRequested(false)}
              >
                Keep editing
              </button>
              <button
                className="primary-button"
                type="button"
                onClick={() => {
                  setRestoreRequested(false);
                  void save(true);
                }}
                disabled={pending || stale}
              >
                Confirm restore
              </button>
            </div>
          </section>
        )}
        {validationError && draft !== saved.body && (
          <p className="inline-error" role="alert">
            {validationError}
          </p>
        )}
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
        <div className="prompt-actions">
          <button
            className="primary-button"
            type="submit"
            disabled={
              !ready ||
              pending ||
              stale ||
              Boolean(validationError) ||
              !draft.trim() ||
              draft === saved.body
            }
          >
            Save prompt
          </button>
          <button
            className="secondary-button"
            type="button"
            disabled={
              !ready ||
              pending ||
              stale ||
              (draft === DEFAULT_QUEST_ASSIGNMENT_PROMPT &&
                saved.body === draft)
            }
            onClick={() => setRestoreRequested(true)}
          >
            Restore default
          </button>
        </div>
        {(notice || pending) && (
          <p className="form-note" role="status">
            {pending ? "Updating prompt…" : notice}
          </p>
        )}
        {!pending && draft !== saved.body && !stale && (
          <p className="form-note" role="status">
            Unsaved changes
          </p>
        )}
      </form>
    </section>
  );
}
