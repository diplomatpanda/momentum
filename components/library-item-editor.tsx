"use client";

import { Archive, ArrowLeft, ExternalLink, RotateCcw } from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { normalizeTags } from "../lib/tags";
import type { LibraryNoteSubtype } from "../lib/library-note";
import { libraryNoteSubtypes } from "../lib/library-note";
import type { LibraryDestinations } from "../lib/workspace-library";
import { LibraryItemLinks } from "./workspace-library";
import { notifyLibraryCardsChanged } from "../lib/library-cards";

export type LibraryEditorItem = {
  id: string;
  kind: string;
  noteSubtype?: LibraryNoteSubtype;
  noteSubtypes?: LibraryNoteSubtype[];
  title: string;
  body: string;
  originalUrl: string | null;
  userComment: string | null;
  tags?: string[];
  reviewStage?: string | null;
  reviewPriority?: number | null;
  status: "active" | "archived";
  version: number;
};

type Fields = {
  title: string;
  body: string;
  context: string;
  tags: string[];
  reviewStage: string;
  reviewPriority: string;
};
type Draft = { fields: Fields; base: Fields; version: number };
type Feedback =
  | { state: "idle" | "saving" | "saved"; text?: string }
  | { state: "error"; text: string }
  | { state: "conflict"; current: LibraryEditorItem };

function fieldsOf(item: LibraryEditorItem): Fields {
  return {
    title: item.title,
    body: item.body,
    context: item.userComment ?? "",
    tags: normalizeTags(item.tags ?? []),
    reviewStage: item.reviewStage ?? "",
    reviewPriority:
      item.reviewPriority === null || item.reviewPriority === undefined
        ? ""
        : String(item.reviewPriority),
  };
}

function sameFields(a: Fields, b: Fields) {
  return (
    a.title === b.title &&
    a.body === b.body &&
    a.context === b.context &&
    a.tags.length === b.tags.length &&
    a.tags.every((tag, index) => tag === b.tags[index]) &&
    a.reviewStage === b.reviewStage &&
    a.reviewPriority === b.reviewPriority
  );
}

function sameTags(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((tag, index) => tag === b[index]);
}

function changedFieldLabels(fields: Fields, base: Fields) {
  const changed: string[] = [];
  if (fields.title !== base.title) changed.push("title");
  if (fields.body !== base.body) changed.push("body");
  if (fields.context !== base.context) changed.push("original context");
  if (!sameTags(fields.tags, base.tags)) changed.push("tags");
  if (fields.reviewStage !== base.reviewStage) changed.push("review stage");
  if (fields.reviewPriority !== base.reviewPriority)
    changed.push("review priority");
  return changed;
}

function noteOutline(body: string) {
  return body
    .split(/\r?\n/)
    .map((line) => line.match(/^#{1,3}\s+(.+?)\s*#*$/))
    .filter((match): match is RegExpMatchArray => Boolean(match?.[1]))
    .map((match, index) => ({
      id: `note-heading-${index + 1}`,
      label: match[1].trim(),
    }));
}

function noteAnchors(body: string) {
  return body
    .split(/\r?\n/)
    .map((line, index) => {
      const trimmed = line.trim();
      if (!trimmed) return null;
      const headingMatch = line.match(/^#{1,3}\s+(.+?)\s*#*$/);
      return {
        id: headingMatch
          ? `note-heading-${index + 1}`
          : `source-line-${index + 1}`,
        label: (headingMatch?.[1] ?? trimmed).trim(),
        kind: headingMatch ? ("heading" as const) : ("paragraph" as const),
      };
    })
    .filter((anchor): anchor is NonNullable<typeof anchor> => Boolean(anchor));
}

function parseFields(
  value: unknown,
  fallbackTags: string[],
  fallbackReviewStage = "",
  fallbackReviewPriority = "",
): Fields | null {
  if (
    !!value &&
    typeof value === "object" &&
    "title" in value &&
    typeof value.title === "string" &&
    "body" in value &&
    typeof value.body === "string" &&
    "context" in value &&
    typeof value.context === "string"
  ) {
    const tags =
      "tags" in value
        ? Array.isArray(value.tags) &&
          value.tags.every((tag) => typeof tag === "string")
          ? normalizeTags(value.tags)
          : null
        : fallbackTags;
    if (!tags) return null;
    return {
      title: value.title,
      body: value.body,
      context: value.context,
      tags,
      reviewStage:
        "reviewStage" in value && typeof value.reviewStage === "string"
          ? value.reviewStage
          : fallbackReviewStage,
      reviewPriority:
        "reviewPriority" in value && typeof value.reviewPriority === "string"
          ? value.reviewPriority
          : fallbackReviewPriority,
    };
  }
  return null;
}

function storeDraft(id: string, draft: Draft | null) {
  try {
    const key = "momentum:library-draft:" + id;
    if (draft) window.sessionStorage.setItem(key, JSON.stringify(draft));
    else window.sessionStorage.removeItem(key);
  } catch {
    // The editor also works where browser storage is unavailable.
  }
}

const libraryReturnSubscribe = () => () => undefined;

const editableSubtypes: LibraryNoteSubtype[] = [
  "resource",
  "gallery",
  "link",
  "tool",
];

function readLibraryReturn(fallback: string) {
  if (typeof window === "undefined") return fallback;
  try {
    const value = window.sessionStorage.getItem("momentum:library-return");
    if (!value) return fallback;
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin || url.pathname !== fallback)
      return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}

function readDraft(
  id: string,
  fallbackTags: string[],
  fallbackReviewStage = "",
  fallbackReviewPriority = "",
): Draft | null {
  try {
    const raw = window.sessionStorage.getItem("momentum:library-draft:" + id);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<Draft>;
    const fields = parseFields(
      value.fields,
      fallbackTags,
      fallbackReviewStage,
      fallbackReviewPriority,
    );
    const base = parseFields(
      value.base,
      fallbackTags,
      fallbackReviewStage,
      fallbackReviewPriority,
    );
    return fields && base && Number.isSafeInteger(value.version)
      ? { fields, base, version: value.version as number }
      : null;
  } catch {
    return null;
  }
}

async function patchItem(id: string, changes: object) {
  const response = await fetch("/api/library/" + encodeURIComponent(id), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(changes),
  });
  const result = (await response.json().catch(() => null)) as {
    item?: LibraryEditorItem;
    error?: string;
  } | null;
  if (response.status === 409 && result?.item)
    return { item: result.item, conflict: true };
  if (!response.ok || !result?.item)
    throw new Error(result?.error ?? "The Library is temporarily unavailable.");
  return { item: result.item, conflict: false };
}

export default function LibraryItemEditor({
  initialItem,
  destinations,
  projects,
}: {
  initialItem: LibraryEditorItem;
  destinations: LibraryDestinations | null;
  projects: { id: string; title: string }[];
}) {
  const [item, setItem] = useState(initialItem);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [feedback, setFeedback] = useState<Feedback>({ state: "idle" });
  const [recovered, setRecovered] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [tagMessage, setTagMessage] = useState<string | null>(null);
  const [readingMode, setReadingMode] = useState(false);
  const [copyAnchorStatus, setCopyAnchorStatus] = useState("");
  const archived = item.status === "archived";
  const defaultBackHref = archived ? "/settings/archive" : "/library";
  const backHref = useSyncExternalStore(
    libraryReturnSubscribe,
    () => readLibraryReturn(defaultBackHref),
    () => defaultBackHref,
  );
  const draftRef = useRef<Draft | null>(null);
  const writing = useRef(false);
  const mounted = useRef(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const review = item.kind === "Review";
  const note = !(
    item.noteSubtypes ?? (item.kind === "Link" ? ["link"] : [])
  ).includes("link");
  const editing = draft !== null && !archived;
  const dirty = draft !== null && !sameFields(draft.fields, draft.base);
  const invalidTitle = editing && !draft.fields.title.trim();
  const invalidReviewPriority =
    editing &&
    draft.fields.reviewPriority.trim() !== "" &&
    (!/^\d+$/.test(draft.fields.reviewPriority.trim()) ||
      Number(draft.fields.reviewPriority) < 1 ||
      Number(draft.fields.reviewPriority) > 999);
  const blocked = feedback.state === "conflict" || feedback.state === "saving";
  const conflict = feedback.state === "conflict" ? feedback.current : null;
  const outline = noteOutline(item.body);
  const anchors = noteAnchors(item.body);
  const bodyLines = item.body.split(/\r?\n/);
  const pendingFields = draft
    ? changedFieldLabels(draft.fields, draft.base)
    : [];
  const conflictFields =
    conflict && draft
      ? changedFieldLabels(draft.fields, fieldsOf(conflict))
      : [];

  const updateDraft = useCallback(
    (next: Draft | null) => {
      draftRef.current = next;
      setDraft(next);
      storeDraft(
        initialItem.id,
        next && (writing.current || !sameFields(next.fields, next.base))
          ? next
          : null,
      );
    },
    [initialItem.id],
  );

  useEffect(() => {
    mounted.current = true;
    const pending = window.setTimeout(() => {
      const restored = readDraft(
        initialItem.id,
        normalizeTags(initialItem.tags ?? []),
        initialItem.reviewStage ?? "",
        initialItem.reviewPriority === null ||
          initialItem.reviewPriority === undefined
          ? ""
          : String(initialItem.reviewPriority),
      );
      if (!restored) return;
      if (
        sameFields(fieldsOf(initialItem), {
          ...restored.fields,
          title: restored.fields.title.trim(),
        })
      ) {
        storeDraft(initialItem.id, null);
        return;
      }
      draftRef.current = restored;
      setDraft(restored);
      setRecovered(true);
      if (
        restored.version !== initialItem.version ||
        initialItem.status === "archived"
      )
        setFeedback({ state: "conflict", current: initialItem });
      else setFeedback({ state: "error", text: "Unsaved draft recovered." });
    }, 0);
    return () => {
      mounted.current = false;
      window.clearTimeout(pending);
    };
  }, [initialItem]);

  useEffect(() => {
    if (editing) titleInput.current?.focus();
  }, [editing]);

  function beginEdit() {
    const fields = fieldsOf(item);
    updateDraft({ fields, base: fields, version: item.version });
    setTagInput("");
    setTagMessage(null);
    setFeedback({ state: "idle" });
  }

  function changeField(field: keyof Fields, value: string) {
    const current = draftRef.current;
    if (!current) return;
    updateDraft({ ...current, fields: { ...current.fields, [field]: value } });
    setTagMessage(null);
    if (feedback.state !== "conflict" && feedback.state !== "saving")
      setFeedback({ state: "idle" });
  }

  function addTagsFromInput() {
    const current = draftRef.current;
    if (!current) return;
    let values: string[];
    try {
      values = normalizeTags(tagInput.split(","));
    } catch (error) {
      setTagMessage(
        error instanceof Error ? error.message : "Enter a valid tag.",
      );
      return;
    }
    if (!values.length) {
      setTagMessage("Enter a tag before adding it.");
      return;
    }
    let combined: string[];
    try {
      combined = normalizeTags([...current.fields.tags, ...values]);
    } catch (error) {
      setTagMessage(
        error instanceof Error ? error.message : "Enter valid tags.",
      );
      return;
    }
    if (combined.length === current.fields.tags.length) {
      setTagMessage("That tag is already added.");
      return;
    }
    updateDraft({
      ...current,
      fields: {
        ...current.fields,
        tags: combined,
      },
    });
    setTagInput("");
    setTagMessage("Tag added.");
    tagInputRef.current?.focus();
    if (feedback.state !== "conflict" && feedback.state !== "saving")
      setFeedback({ state: "idle" });
  }

  function removeTag(tag: string) {
    const current = draftRef.current;
    if (!current) return;
    updateDraft({
      ...current,
      fields: {
        ...current.fields,
        tags: current.fields.tags.filter((value) => value !== tag),
      },
    });
    setTagMessage("Tag removed.");
    tagInputRef.current?.focus();
    if (feedback.state !== "conflict" && feedback.state !== "saving")
      setFeedback({ state: "idle" });
  }

  function toggleSubtype(subtype: LibraryNoteSubtype) {
    const current = draftRef.current;
    if (!current) return;
    const has = libraryNoteSubtypes(item.kind, current.fields.tags).includes(
      subtype,
    );
    const tags = current.fields.tags.filter((tag) => {
      const value = tag.toLowerCase();
      return value !== `subtype:${subtype}` && value !== `type:${subtype}`;
    });
    if (!has) tags.push(`subtype:${subtype}`);
    updateDraft({ ...current, fields: { ...current.fields, tags } });
    setTagMessage(`${subtype} subtype ${has ? "removed" : "added"}.`);
  }

  const save = useCallback(
    async (finish = false) => {
      const submitted = draftRef.current;
      if (
        !submitted ||
        writing.current ||
        feedback.state === "conflict" ||
        item.status !== "active"
      )
        return;
      if (sameFields(submitted.fields, submitted.base)) {
        if (finish) {
          updateDraft(null);
          setRecovered(false);
          window.requestAnimationFrame(() => heading.current?.focus());
        }
        return;
      }
      const fields = {
        ...submitted.fields,
        title: submitted.fields.title.trim(),
      };
      if (!fields.title || invalidReviewPriority) return;
      writing.current = true;
      setFeedback({ state: "saving" });
      try {
        const result = await patchItem(item.id, {
          version: submitted.version,
          title: fields.title,
          body: note ? fields.body : undefined,
          context: fields.context || null,
          tags: fields.tags,
          reviewStage: fields.reviewStage.trim() || null,
          reviewPriority: fields.reviewPriority.trim()
            ? Number(fields.reviewPriority)
            : null,
        });
        if (!mounted.current) return;
        const saved = fieldsOf(result.item);
        if (
          result.conflict &&
          (result.item.status !== "active" || !sameFields(saved, fields))
        ) {
          setFeedback({ state: "conflict", current: result.item });
          return;
        }
        const latest = draftRef.current;
        const stillCurrent = latest === submitted;
        setItem(result.item);
        writing.current = false;
        updateDraft(
          finish && stillCurrent
            ? null
            : {
                fields: stillCurrent ? saved : (latest?.fields ?? saved),
                base: saved,
                version: result.item.version,
              },
        );
        setRecovered(false);
        setFeedback({ state: stillCurrent ? "saved" : "idle" });
        notifyLibraryCardsChanged();
        if (finish && stillCurrent)
          window.requestAnimationFrame(() => heading.current?.focus());
      } catch (error) {
        if (!mounted.current) return;
        setFeedback({
          state: "error",
          text: error instanceof Error ? error.message : "Try again.",
        });
      } finally {
        writing.current = false;
      }
    },
    [
      feedback.state,
      invalidReviewPriority,
      item.id,
      item.status,
      note,
      updateDraft,
    ],
  );

  useEffect(() => {
    if (
      !editing ||
      !dirty ||
      invalidTitle ||
      invalidReviewPriority ||
      feedback.state !== "idle"
    )
      return;
    const timer = window.setTimeout(() => void save(), 700);
    return () => window.clearTimeout(timer);
  }, [
    draft,
    editing,
    dirty,
    invalidTitle,
    invalidReviewPriority,
    feedback.state,
    save,
  ]);

  function loadLatest(latest: LibraryEditorItem) {
    setItem(latest);
    updateDraft(null);
    setRecovered(false);
    setFeedback({ state: "idle" });
    window.requestAnimationFrame(() => heading.current?.focus());
  }

  function reapply(latest: LibraryEditorItem) {
    const pending = draftRef.current;
    if (!pending || latest.status !== "active") return;
    const base = fieldsOf(latest);
    setItem(latest);
    updateDraft({
      base,
      version: latest.version,
      fields: {
        title:
          pending.fields.title === pending.base.title
            ? base.title
            : pending.fields.title,
        body:
          pending.fields.body === pending.base.body
            ? base.body
            : pending.fields.body,
        context:
          pending.fields.context === pending.base.context
            ? base.context
            : pending.fields.context,
        tags: sameTags(pending.fields.tags, pending.base.tags)
          ? base.tags
          : pending.fields.tags,
        reviewStage:
          pending.fields.reviewStage === pending.base.reviewStage
            ? base.reviewStage
            : pending.fields.reviewStage,
        reviewPriority:
          pending.fields.reviewPriority === pending.base.reviewPriority
            ? base.reviewPriority
            : pending.fields.reviewPriority,
      },
    });
    setFeedback({ state: "idle" });
  }

  async function changeStatus(status: LibraryEditorItem["status"]) {
    if (writing.current || conflict || draftRef.current) return;
    writing.current = true;
    setFeedback({ state: "saving" });
    try {
      const result = await patchItem(item.id, {
        version: item.version,
        status,
      });
      if (!mounted.current) return;
      if (result.conflict && result.item.status !== status) {
        setFeedback({ state: "conflict", current: result.item });
        return;
      }
      setItem(result.item);
      setFeedback({
        state: "saved",
        text:
          status === "archived" ? "Moved to Archived." : "Restored to Library.",
      });
      notifyLibraryCardsChanged();
      window.requestAnimationFrame(() => heading.current?.focus());
    } catch (error) {
      if (!mounted.current) return;
      setFeedback({
        state: "error",
        text: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      writing.current = false;
    }
  }

  return (
    <article id="source-note" className="library-detail library-editor">
      <Link className="detail-link" href={backHref}>
        <ArrowLeft size={16} aria-hidden="true" />
        {archived ? "Back to Archive" : "Back to Library"}
      </Link>
      <div className="library-editor-heading">
        <div>
          <p className="eyebrow">
            {archived
              ? "Archived"
              : review
                ? "Review item"
                : note
                  ? "Saved note"
                  : "Saved link"}
          </p>
          <h1 ref={heading} tabIndex={-1}>
            {editing ? "Edit saved item" : item.title}
          </h1>
        </div>
        {!editing && note && (
          <button
            type="button"
            className="secondary-button"
            aria-pressed={readingMode}
            onClick={() => setReadingMode((current) => !current)}
          >
            {readingMode ? "Exit reading mode" : "Reading mode"}
          </button>
        )}
      </div>

      {conflict && (
        <div className="editor-callout editor-conflict" role="alert">
          <p>
            {conflict.status === "archived"
              ? "This item is archived. Restore it before editing."
              : "This item changed in another tab. Review the latest saved version before applying your changes."}
          </p>
          <details>
            <summary>Latest saved version</summary>
            <p>
              <strong>{conflict.title}</strong>
            </p>
            <pre className="capture-raw">
              <span>{conflict.body}</span>
            </pre>
            {conflict.userComment && (
              <p className="capture-context">{conflict.userComment}</p>
            )}
            {conflict.tags && conflict.tags.length > 0 && (
              <p className="capture-context">
                Tags: {normalizeTags(conflict.tags).join(", ")}
              </p>
            )}
          </details>
          <div className="editor-actions">
            <button
              type="button"
              className="button button-ghost"
              onClick={() => loadLatest(conflict)}
            >
              Load latest
            </button>
            {draft && conflict.status === "active" && (
              <button
                type="button"
                className="button button-primary"
                onClick={() => reapply(conflict)}
              >
                Reapply my edits
              </button>
            )}
          </div>
          {draft && (
            <p className="form-note">
              Field comparison:{" "}
              {conflictFields.length
                ? conflictFields.join(", ")
                : "no local field changes"}
              .
            </p>
          )}
        </div>
      )}

      {editing ? (
        <div className="editor-fields">
          {pendingFields.length > 0 && (
            <p className="editor-callout" role="status">
              Pending edits before leaving: {pendingFields.join(", ")}.
            </p>
          )}
          {recovered && (
            <p className="form-note">Draft recovered from this tab.</p>
          )}
          <label htmlFor="library-item-title">Title</label>
          <input
            ref={titleInput}
            id="library-item-title"
            maxLength={200}
            value={draft.fields.title}
            onChange={(event) => changeField("title", event.target.value)}
            aria-invalid={invalidTitle}
            aria-describedby={
              invalidTitle ? "library-item-title-error" : undefined
            }
          />
          {invalidTitle && (
            <p id="library-item-title-error" className="form-note">
              Enter a title to save your edits.
            </p>
          )}
          {note ? (
            <>
              <label htmlFor="library-item-body">Note text</label>
              <textarea
                id="library-item-body"
                value={draft.fields.body}
                onChange={(event) => changeField("body", event.target.value)}
              />
            </>
          ) : (
            <pre className="capture-raw">
              <span>{item.body}</span>
            </pre>
          )}
          <label htmlFor="library-item-context">Context</label>
          <textarea
            id="library-item-context"
            className="editor-context"
            value={draft.fields.context}
            onChange={(event) => changeField("context", event.target.value)}
          />
          <label htmlFor="library-item-review-stage">
            Review stage (optional)
          </label>
          <input
            id="library-item-review-stage"
            maxLength={80}
            value={draft.fields.reviewStage}
            onChange={(event) => changeField("reviewStage", event.target.value)}
          />
          <label htmlFor="library-item-review-priority">
            Review priority (1–999, optional)
          </label>
          <input
            id="library-item-review-priority"
            type="number"
            min={1}
            max={999}
            step={1}
            inputMode="numeric"
            value={draft.fields.reviewPriority}
            onChange={(event) =>
              changeField("reviewPriority", event.target.value)
            }
            aria-invalid={invalidReviewPriority}
            aria-describedby={
              invalidReviewPriority
                ? "library-item-review-priority-error"
                : undefined
            }
          />
          {invalidReviewPriority && (
            <p id="library-item-review-priority-error" className="form-note">
              Enter a whole number from 1 to 999, or leave priority blank.
            </p>
          )}
          <div className="tag-editor">
            <label htmlFor="library-item-tag-input">Tags</label>
            <div
              className="tag-subtype-controls"
              role="group"
              aria-label="Note subtypes"
            >
              <span className="form-note">Note subtypes</span>
              {editableSubtypes.map((subtype) => {
                const selected = libraryNoteSubtypes(
                  item.kind,
                  draft.fields.tags,
                ).includes(subtype);
                return (
                  <button
                    key={subtype}
                    type="button"
                    className={selected ? "tag-chip selected" : "tag-chip"}
                    aria-pressed={selected}
                    onClick={() => toggleSubtype(subtype)}
                  >
                    {subtype}
                  </button>
                );
              })}
            </div>
            <div className="tag-chips" role="group" aria-label="Selected tags">
              {draft.fields.tags.map((tag) => (
                <span className="tag-chip" key={tag}>
                  {tag}
                  <button
                    type="button"
                    aria-label={`Remove tag ${tag}`}
                    onClick={() => removeTag(tag)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
            <div className="tag-input-row">
              <input
                id="library-item-tag-input"
                ref={tagInputRef}
                value={tagInput}
                placeholder="Add a tag"
                onChange={(event) => setTagInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === ",") {
                    event.preventDefault();
                    addTagsFromInput();
                  }
                }}
                aria-describedby="library-item-tags-help"
              />
              <button
                type="button"
                className="button button-ghost"
                onClick={addTagsFromInput}
              >
                Add tag
              </button>
            </div>
            <p id="library-item-tags-help" className="form-note" role="status">
              {tagMessage ?? "Tags are lowercase, up to 40 characters each."}
            </p>
          </div>
          <div className="editor-toolbar">
            <p className="editor-save-status" role="status">
              {feedback.state === "saving" && "Saving…"}
              {feedback.state === "saved" && "Saved"}
              {feedback.state === "idle" && dirty && "Changes pending"}
            </p>
            <div className="editor-actions">
              {feedback.state === "error" && (
                <button
                  type="button"
                  className="button button-ghost"
                  disabled={invalidTitle}
                  onClick={() => void save()}
                >
                  Retry
                </button>
              )}
              {recovered && (
                <button
                  type="button"
                  className="button button-ghost"
                  disabled={feedback.state === "saving"}
                  onClick={() => loadLatest(conflict ?? item)}
                >
                  Discard draft
                </button>
              )}
              <button
                type="button"
                className="button button-primary"
                disabled={blocked || invalidTitle || invalidReviewPriority}
                onClick={() => void save(true)}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {outline.length > 0 && (
            <details className="library-note-outline" open={!readingMode}>
              <summary>Note outline</summary>
              <nav aria-label="Note headings">
                <ol>
                  {outline.map((heading) => (
                    <li key={heading.id}>
                      <a href={`#${heading.id}`}>{heading.label}</a>
                    </li>
                  ))}
                </ol>
              </nav>
            </details>
          )}
          {anchors.length > 0 && (
            <nav
              className="library-note-link-tools"
              aria-label="Copy note links"
            >
              <span>Copy a direct link:</span>
              <ul>
                {anchors.map((anchor) => (
                  <li key={anchor.id}>
                    <button
                      type="button"
                      className="button button-ghost"
                      onClick={() => {
                        const url = new URL(window.location.href);
                        url.hash = anchor.id;
                        const copy = navigator.clipboard?.writeText(
                          url.toString(),
                        );
                        if (!copy) {
                          setCopyAnchorStatus(
                            "Copy is unavailable. Select the link from the address bar.",
                          );
                          return;
                        }
                        void copy.then(
                          () =>
                            setCopyAnchorStatus(
                              `${anchor.kind === "heading" ? "Heading" : "Paragraph"} link copied.`,
                            ),
                          () =>
                            setCopyAnchorStatus(
                              "Copy is unavailable. Select the link from the address bar.",
                            ),
                        );
                      }}
                    >
                      Copy {anchor.kind} link: {anchor.label}
                    </button>
                  </li>
                ))}
              </ul>
              {copyAnchorStatus && (
                <span role="status">{copyAnchorStatus}</span>
              )}
            </nav>
          )}
          <pre id="note-body" className="capture-raw">
            {bodyLines.map((line, index) => {
              const headingMatch = line.match(/^#{1,3}\s+(.+?)\s*#*$/);
              return (
                <span
                  key={`${index}-${line}`}
                  id={
                    headingMatch
                      ? `note-heading-${index + 1}`
                      : line.trim()
                        ? `source-line-${index + 1}`
                        : undefined
                  }
                >
                  {line}
                  {index < bodyLines.length - 1 ? "\n" : ""}
                </span>
              );
            })}
          </pre>
          {!readingMode && item.originalUrl && (
            <p>
              <a
                className="detail-link"
                href={item.originalUrl}
                rel="noreferrer"
                target="_blank"
              >
                Open original URL <ExternalLink size={15} aria-hidden="true" />
              </a>
            </p>
          )}
          {!readingMode && item.userComment && (
            <>
              <h2>Context</h2>
              <p className="capture-context">{item.userComment}</p>
            </>
          )}
          {!readingMode && item.tags && item.tags.length > 0 && (
            <section className="saved-tags">
              <h2>Tags</h2>
              <div className="tag-chips">
                {normalizeTags(item.tags).map((tag) => (
                  <span className="tag-chip" key={tag}>
                    {tag}
                  </span>
                ))}
              </div>
            </section>
          )}
          {!readingMode && (
            <div className="editor-actions">
              {!archived && (
                <button
                  type="button"
                  className="button button-primary"
                  disabled={blocked}
                  onClick={beginEdit}
                >
                  Edit
                </button>
              )}
              <button
                type="button"
                className="button button-ghost"
                disabled={blocked}
                onClick={() =>
                  void changeStatus(archived ? "active" : "archived")
                }
              >
                {archived ? (
                  <RotateCcw size={16} aria-hidden="true" />
                ) : (
                  <Archive size={16} aria-hidden="true" />
                )}
                {archived ? "Restore" : "Archive"}
              </button>
            </div>
          )}
          {feedback.state === "saved" && feedback.text && (
            <p className="form-note" role="status">
              {feedback.text}
            </p>
          )}
        </>
      )}
      {feedback.state === "error" && (
        <p className="form-note" role="alert">
          {editing ? "Couldn’t save. " : ""}
          {feedback.text}
        </p>
      )}
      {!readingMode && (
        <LibraryItemLinks
          item={item}
          destinations={destinations}
          projects={projects}
          canConvert={!review}
        />
      )}
    </article>
  );
}
