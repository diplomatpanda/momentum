"use client";

import { Pencil } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { Project } from "../lib/workspace";
import { WorkspaceWriteError, workspaceWrite } from "./workspace-form";

type InlineField = "title" | "goal";

type Draft = {
  name: string;
  description: string;
  baseName: string;
  baseDescription: string;
  version: number;
};

type Feedback =
  | { state: "idle" | "saving" | "saved"; text?: string }
  | { state: "error" | "conflict"; text: string };

function isProject(value: unknown): value is Project {
  return Boolean(
    value &&
    typeof value === "object" &&
    "id" in value &&
    typeof value.id === "string" &&
    "name" in value &&
    typeof value.name === "string" &&
    "description" in value &&
    typeof value.description === "string" &&
    "version" in value &&
    typeof value.version === "number",
  );
}

function fieldsOf(project: Project): Omit<Draft, "version"> {
  return {
    name: project.name,
    description: project.description,
    baseName: project.name,
    baseDescription: project.description,
  };
}

function changedFields(draft: Draft, project: Project) {
  return {
    name: draft.name === draft.baseName ? project.name : draft.name,
    description:
      draft.description === draft.baseDescription
        ? project.description
        : draft.description,
  };
}

/**
 * Shared in-place project title/goal editing.
 *
 * The returned title is a complete heading and the returned goal is a complete
 * goal block so callers can place them into the existing project layout without
 * duplicating controls or save state. Both fields use one optimistic versioned
 * PATCH and remain mounted together until Done or Cancel.
 */
export function useProjectInlineEditor(
  project: Project,
  onSaved: (project: Project) => void,
): { title: ReactNode; goal: ReactNode; editing: boolean } {
  const [current, setCurrent] = useState(project);
  const currentRef = useRef(project);
  const [draft, setDraft] = useState<Draft | null>(null);
  const draftRef = useRef<Draft | null>(null);
  const [activeFields, setActiveFields] = useState<InlineField[]>([]);
  const [feedback, setFeedback] = useState<Feedback>({ state: "idle" });
  const [conflict, setConflict] = useState<Project | null>(null);
  const writing = useRef(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const goalInput = useRef<HTMLTextAreaElement>(null);
  const titleTrigger = useRef<HTMLButtonElement>(null);
  const goalTrigger = useRef<HTMLButtonElement>(null);
  const lastField = useRef<InlineField | null>(null);

  useEffect(() => {
    currentRef.current = current;
  }, [current]);

  useEffect(() => {
    // A refresh after a successful save supplies the canonical project. Never
    // overwrite a draft that is being edited with an older server render.
    if (draftRef.current) return;
    if (
      project.id === currentRef.current.id &&
      project.version === currentRef.current.version
    )
      return;
    currentRef.current = project;
    setCurrent(project);
    setFeedback({ state: "idle" });
    setConflict(null);
  }, [project]);

  const focusLastControl = useCallback(() => {
    window.requestAnimationFrame(() => {
      const control =
        lastField.current === "goal"
          ? goalTrigger.current
          : titleTrigger.current;
      control?.focus({ preventScroll: true });
    });
  }, []);

  const closeEditing = useCallback(() => {
    draftRef.current = null;
    setDraft(null);
    setActiveFields([]);
    setConflict(null);
    setFeedback({ state: "idle" });
    focusLastControl();
  }, [focusLastControl]);

  const beginEdit = useCallback(
    (field: InlineField) => {
      if (currentRef.current.state === "archived" || conflict) return;
      lastField.current = field;
      if (!draftRef.current) {
        const fields = fieldsOf(currentRef.current);
        const next = { ...fields, version: currentRef.current.version };
        draftRef.current = next;
        setDraft(next);
      }
      setActiveFields((fields) =>
        fields.includes(field) ? fields : [...fields, field],
      );
      setFeedback({ state: "idle" });
    },
    [conflict],
  );

  useEffect(() => {
    if (!draft) return;
    window.requestAnimationFrame(() => {
      if (lastField.current === "title")
        titleInput.current?.focus({ preventScroll: true });
      else if (lastField.current === "goal")
        goalInput.current?.focus({ preventScroll: true });
    });
  }, [activeFields, draft]);

  const updateDraft = useCallback(
    (field: InlineField, value: string) => {
      const previous = draftRef.current;
      if (!previous) return;
      const next = {
        ...previous,
        [field === "title" ? "name" : "description"]: value,
      } as Draft;
      draftRef.current = next;
      setDraft(next);
      if (feedback.state !== "saving") setFeedback({ state: "idle" });
    },
    [feedback.state],
  );

  const save = useCallback(
    async (finish: boolean) => {
      const submitted = draftRef.current;
      const savedProject = currentRef.current;
      if (!submitted || writing.current || conflict) return;
      const name = submitted.name.trim();
      if (!name) {
        setFeedback({ state: "error", text: "A project title is required." });
        return;
      }
      if (
        name === submitted.baseName &&
        submitted.description === submitted.baseDescription
      ) {
        if (finish) closeEditing();
        return;
      }
      writing.current = true;
      setFeedback({ state: "saving" });
      try {
        const result = await workspaceWrite(
          `/api/projects/${encodeURIComponent(savedProject.id)}`,
          "PATCH",
          {
            version: submitted.version,
            name,
            description: submitted.description,
          },
        );
        const saved = result?.project;
        if (!isProject(saved))
          throw new Error("The project response was invalid.");
        currentRef.current = saved;
        setCurrent(saved);
        onSaved(saved);
        const latestDraft = draftRef.current;
        const stillCurrent = latestDraft === submitted;
        if (finish && stillCurrent) {
          closeEditing();
        } else {
          const next: Draft = {
            name: stillCurrent ? saved.name : (latestDraft?.name ?? saved.name),
            description: stillCurrent
              ? saved.description
              : (latestDraft?.description ?? saved.description),
            baseName: saved.name,
            baseDescription: saved.description,
            version: saved.version,
          };
          draftRef.current = next;
          setDraft(next);
          setFeedback(
            stillCurrent
              ? { state: "saved", text: "Saved" }
              : { state: "idle" },
          );
        }
      } catch (error) {
        if (error instanceof WorkspaceWriteError && error.status === 409) {
          const latest =
            error.body &&
            typeof error.body === "object" &&
            "project" in error.body
              ? error.body.project
              : null;
          if (isProject(latest)) {
            setConflict(latest);
            setFeedback({
              state: "conflict",
              text: "This project changed elsewhere. Review the latest version before retrying.",
            });
            return;
          }
        }
        setFeedback({
          state: "error",
          text:
            error instanceof Error
              ? error.message
              : "Could not save the project. Try again.",
        });
      } finally {
        writing.current = false;
      }
    },
    [closeEditing, conflict, onSaved],
  );

  const loadLatest = useCallback(
    (latest: Project) => {
      currentRef.current = latest;
      setCurrent(latest);
      closeEditing();
    },
    [closeEditing],
  );

  const reapply = useCallback((latest: Project) => {
    const pending = draftRef.current;
    if (!pending || latest.state === "archived") return;
    const next: Draft = {
      ...changedFields(pending, latest),
      baseName: latest.name,
      baseDescription: latest.description,
      version: latest.version,
    };
    currentRef.current = latest;
    draftRef.current = next;
    setCurrent(latest);
    setDraft(next);
    setConflict(null);
    setFeedback({ state: "idle" });
  }, []);

  const onInputKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (writing.current) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeEditing();
      } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void save(true);
      }
    },
    [closeEditing, save],
  );

  const titleEditing = Boolean(draft && activeFields.includes("title"));
  const goalEditing = Boolean(draft && activeFields.includes("goal"));
  const editing = Boolean(draft);
  const dirty = Boolean(
    draft &&
    (draft.name !== draft.baseName ||
      draft.description !== draft.baseDescription),
  );
  const titleValue = draft?.name ?? current.name;
  const goalValue = draft?.description ?? current.description;
  const archived = current.state === "archived";

  const title = (
    <>
      <h1
        className="project-inline-title"
        onClick={() => {
          if (!titleEditing && !archived) beginEdit("title");
        }}
      >
        {titleEditing ? (
          <input
            ref={titleInput}
            className="project-inline-field"
            aria-label="Project title"
            value={titleValue}
            maxLength={200}
            onChange={(event) =>
              updateDraft("title", event.currentTarget.value)
            }
            onKeyDown={onInputKeyDown}
          />
        ) : (
          titleValue
        )}
      </h1>
      {!archived && !titleEditing && (
        <button
          ref={titleTrigger}
          type="button"
          className="project-inline-icon"
          aria-label="Edit title"
          title="Edit title"
          onClick={() => beginEdit("title")}
        >
          <Pencil size={16} aria-hidden="true" />
        </button>
      )}
    </>
  );

  const goal = (
    <>
      <h2 id="project-goal-heading">Goal</h2>
      {goalEditing ? (
        <textarea
          ref={goalInput}
          className="project-inline-field project-inline-goal"
          aria-label="Project goal"
          value={goalValue}
          rows={4}
          onChange={(event) => updateDraft("goal", event.currentTarget.value)}
          onKeyDown={onInputKeyDown}
        />
      ) : archived ? (
        <p className="workspace-subtitle">
          {goalValue.trim() ? goalValue : "No goal recorded."}
        </p>
      ) : (
        <div className="project-inline-goal-display">
          <span
            className="project-inline-trigger project-inline-goal-trigger"
            onClick={() => beginEdit("goal")}
          >
            <span className="workspace-subtitle">
              {goalValue.trim() ? goalValue : "No goal recorded."}
            </span>
          </span>
          <button
            ref={goalTrigger}
            type="button"
            className="project-inline-icon"
            aria-label="Edit goal"
            title="Edit goal"
            onClick={() => beginEdit("goal")}
          >
            <Pencil size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      {editing && (
        <div className="project-inline-toolbar">
          <p className="project-inline-status" role="status">
            {feedback.state === "saving" && "Saving…"}
            {feedback.state === "saved" && "Saved"}
            {feedback.state === "idle" && dirty && "Changes pending"}
            {feedback.state === "error" && feedback.text}
          </p>
          <div className="project-inline-actions">
            {feedback.state === "error" && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => void save(false)}
              >
                Retry
              </button>
            )}
            <button
              type="button"
              className="secondary-button"
              disabled={feedback.state === "saving"}
              onClick={closeEditing}
            >
              Cancel
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={
                feedback.state === "saving" || feedback.state === "conflict"
              }
              onClick={() => void save(true)}
            >
              Done
            </button>
          </div>
        </div>
      )}
      {conflict && (
        <div className="project-inline-conflict" role="alert">
          <p>{feedback.text}</p>
          <details>
            <summary>Latest saved version</summary>
            <p>
              <strong>{conflict.name}</strong>
            </p>
            <p>{conflict.description || "No goal recorded."}</p>
          </details>
          <div className="project-inline-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => loadLatest(conflict)}
            >
              Load latest
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() => reapply(conflict)}
            >
              Reapply my edits
            </button>
          </div>
        </div>
      )}
    </>
  );

  return { title, goal, editing };
}
