"use client";

import {
  Archive,
  ArrowLeft,
  ExternalLink,
  Pencil,
  RotateCcw,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { normalizeTags } from "../lib/tags";
import {
  LIBRARY_NOTE_SUBTYPES,
  libraryNoteSubtypes,
  type LibraryNoteSubtype,
} from "../lib/library-note";
import { LibraryAttachmentPicker } from "./library-attachment-picker";
import { LibraryMediaGallery } from "./library-media-gallery";
import { LibraryItemPreview } from "./library-item-preview";
import { notifyLibraryCardsChanged } from "../lib/library-cards";
import MarkdownNoteRenderer from "./markdown-note-renderer";
import { LinkifiedText } from "./linkified-text";

const MarkdownNoteEditor = dynamic(() => import("./markdown-note-editor"), {
  ssr: false,
  loading: () => (
    <div className="markdown-note-editor-loading">Loading editor…</div>
  ),
});

export type LibraryEditorItem = {
  id: string;
  kind: string;
  title: string;
  body: string;
  originalUrl: string | null;
  tags?: string[];
  status: "active" | "archived";
  version: number;
};

type Fields = {
  title: string;
  body: string;
  tags: string[];
};
type NoteField = "title" | "body" | "tags";
type Draft = { fields: Fields; base: Fields; version: number };
type Feedback =
  | { state: "idle" | "saving" | "saved"; text?: string }
  | { state: "error"; text: string }
  | { state: "conflict"; current: LibraryEditorItem };

function fieldsOf(item: LibraryEditorItem): Fields {
  return {
    title: item.title,
    body: item.body,
    tags: normalizeTags(item.tags ?? []),
  };
}

function sameFields(a: Fields, b: Fields) {
  return a.title === b.title && a.body === b.body && sameTags(a.tags, b.tags);
}

function sameTags(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((tag, index) => tag === b[index]);
}

function changedNoteFields(fields: Fields, base: Fields): NoteField[] {
  const changed: NoteField[] = [];
  if (fields.title !== base.title) changed.push("title");
  if (fields.body !== base.body) changed.push("body");
  if (!sameTags(fields.tags, base.tags)) changed.push("tags");
  return changed;
}

function isInlineEditClick(event: MouseEvent<HTMLElement>) {
  return (
    !event.defaultPrevented &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    window.getSelection()?.isCollapsed !== false &&
    !(
      event.target instanceof Element &&
      event.target.closest(
        "a, button, input, textarea, select, summary, .note-source-anchor",
      )
    )
  );
}

function noteOutline(body: string) {
  return body
    .split(/\r?\n/)
    .map((line, index) => {
      const match = line.match(/^#{1,3}\s+(.+?)\s*#*$/);
      return match
        ? { id: `note-heading-${index + 1}`, label: match[1].trim() }
        : null;
    })
    .filter((heading): heading is { id: string; label: string } =>
      Boolean(heading),
    );
}

function parseFields(value: unknown, fallbackTags: string[]): Fields | null {
  if (
    !!value &&
    typeof value === "object" &&
    "title" in value &&
    typeof value.title === "string" &&
    "body" in value &&
    typeof value.body === "string"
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
      tags,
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

function readDraft(id: string, fallbackTags: string[]): Draft | null {
  try {
    const raw = window.sessionStorage.getItem("momentum:library-draft:" + id);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<Draft>;
    const fields = parseFields(value.fields, fallbackTags);
    const base = parseFields(value.base, fallbackTags);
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
  gallery,
  preview,
  children,
}: {
  initialItem: LibraryEditorItem;
  gallery: Omit<ComponentProps<typeof LibraryMediaGallery>, "canReorder">;
  preview?: Omit<ComponentProps<typeof LibraryItemPreview>, "editable">;
  children?: ReactNode;
}) {
  const [item, setItem] = useState(initialItem);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [feedback, setFeedback] = useState<Feedback>({ state: "idle" });
  const [recovered, setRecovered] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [tagMessage, setTagMessage] = useState<string | null>(null);
  const [noteFields, setNoteFields] = useState<NoteField[]>([]);
  const editControls = useRef<
    Partial<Record<NoteField, HTMLButtonElement | null>>
  >({});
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
  const archiveControl = useRef<HTMLButtonElement>(null);
  const review = item.kind === "Review";
  const note = item.kind !== "Link";
  const editing = draft !== null && !archived;
  const dirty = draft !== null && !sameFields(draft.fields, draft.base);
  const invalidTitle = editing && !draft.fields.title.trim();
  const blocked = feedback.state === "conflict" || feedback.state === "saving";
  const conflict = feedback.state === "conflict" ? feedback.current : null;
  const titleEditing = editing && noteFields.includes("title");
  const bodyEditing = editing && note && noteFields.includes("body");
  const canEdit = !archived && !conflict && (!blocked || editing);
  const canEditNote = note && canEdit;
  const tags = editing ? draft.fields.tags : normalizeTags(item.tags ?? []);
  const lastField = noteFields.at(-1);
  const outline = noteOutline(item.body);
  const conflictFields =
    conflict && draft
      ? changedNoteFields(draft.fields, fieldsOf(conflict))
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
      setNoteFields(changedNoteFields(restored.fields, restored.base));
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
    if (titleEditing && lastField === "title")
      titleInput.current?.focus({ preventScroll: true });
  }, [lastField, titleEditing]);

  function beginEdit(field: NoteField) {
    if (!canEdit) return null;
    let current = draftRef.current;
    if (!current) {
      if (writing.current) return null;
      const fields = fieldsOf(item);
      current = { fields, base: fields, version: item.version };
      updateDraft(current);
      setFeedback({ state: "idle" });
    }
    setNoteFields((fields) => [
      ...fields.filter((value) => value !== field),
      field,
    ]);
    return current;
  }

  const finishEditing = useCallback(() => {
    updateDraft(null);
    setNoteFields([]);
    setRecovered(false);
    window.requestAnimationFrame(() => {
      const control =
        lastField === "tags"
          ? tagInputRef.current
          : lastField
            ? editControls.current[lastField]
            : null;
      (control ?? heading.current)?.focus({ preventScroll: true });
    });
  }, [lastField, updateDraft]);

  function changeField(field: "title" | "body", value: string) {
    const current = draftRef.current;
    if (!current) return;
    updateDraft({ ...current, fields: { ...current.fields, [field]: value } });
    setTagMessage(null);
    if (feedback.state !== "conflict" && feedback.state !== "saving")
      setFeedback({ state: "idle" });
  }

  function addTagsFromInput() {
    if (!canEdit) return;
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
      combined = normalizeTags([...tags, ...values]);
    } catch (error) {
      setTagMessage(
        error instanceof Error ? error.message : "Enter valid tags.",
      );
      return;
    }
    if (combined.length === tags.length) {
      setTagMessage("That tag is already added.");
      return;
    }
    const current = beginEdit("tags");
    if (!current) return;
    updateDraft({
      ...current,
      fields: { ...current.fields, tags: combined },
    });
    setTagInput("");
    setTagMessage("Tag added.");
    tagInputRef.current?.focus();
    if (feedback.state !== "conflict" && feedback.state !== "saving")
      setFeedback({ state: "idle" });
  }

  function removeTag(tag: string) {
    const current = beginEdit("tags");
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
    const selected = libraryNoteSubtypes(item.kind, tags).includes(subtype);
    let nextTags: string[];
    try {
      nextTags = selected
        ? tags.filter((tag) => tag.replace(/^(subtype|type):/, "") !== subtype)
        : normalizeTags([...tags, `subtype:${subtype}`]);
    } catch (error) {
      setTagMessage(
        error instanceof Error ? error.message : "Enter valid tags.",
      );
      return;
    }
    if (sameTags(tags, nextTags)) return;
    const current = beginEdit("tags");
    if (!current) return;
    updateDraft({ ...current, fields: { ...current.fields, tags: nextTags } });
    setTagMessage(`${subtype} subtype ${selected ? "removed" : "added"}.`);
    if (feedback.state !== "conflict" && feedback.state !== "saving")
      setFeedback({ state: "idle" });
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
        if (finish) finishEditing();
        return;
      }
      const fields = {
        ...submitted.fields,
        title: submitted.fields.title.trim(),
      };
      if (!fields.title) return;
      writing.current = true;
      setFeedback({ state: "saving" });
      try {
        const result = await patchItem(item.id, {
          version: submitted.version,
          title: fields.title,
          body: note ? fields.body : undefined,
          tags: fields.tags,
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
        if (finish && stillCurrent) finishEditing();
        else
          updateDraft({
            fields: stillCurrent ? saved : (latest?.fields ?? saved),
            base: saved,
            version: result.item.version,
          });
        setRecovered(false);
        setFeedback({ state: stillCurrent ? "saved" : "idle" });
        notifyLibraryCardsChanged();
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
    [feedback.state, finishEditing, item.id, item.status, note, updateDraft],
  );

  useEffect(() => {
    if (!editing || !dirty || invalidTitle || feedback.state !== "idle") return;
    const timer = window.setTimeout(() => void save(), 700);
    return () => window.clearTimeout(timer);
  }, [draft, editing, dirty, invalidTitle, feedback.state, save]);

  function loadLatest(latest: LibraryEditorItem) {
    setItem(latest);
    finishEditing();
    setFeedback({ state: "idle" });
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
        tags: sameTags(pending.fields.tags, pending.base.tags)
          ? base.tags
          : pending.fields.tags,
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
      window.requestAnimationFrame(() =>
        archiveControl.current?.focus({ preventScroll: true }),
      );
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

  const titleField = draft && (
    <div
      className={
        note ? "editor-fields library-inline-title-field" : "editor-fields"
      }
    >
      <label
        htmlFor="library-item-title"
        className={note ? "sr-only" : undefined}
      >
        Title
      </label>
      <input
        ref={titleInput}
        id="library-item-title"
        maxLength={200}
        value={draft.fields.title}
        onChange={(event) => changeField("title", event.target.value)}
        aria-invalid={invalidTitle}
        aria-describedby={invalidTitle ? "library-item-title-error" : undefined}
      />
      {invalidTitle && (
        <p id="library-item-title-error" className="form-note">
          Enter a title to save your edits.
        </p>
      )}
    </div>
  );
  const attachmentPicker = (
    <LibraryAttachmentPicker
      itemId={item.id}
      nextPosition={Math.max(
        0,
        ...gallery.attachments.map((attachment) => attachment.position + 1),
      )}
      disabled={Boolean(conflict)}
      toolbar
    />
  );

  const tagEditor = (
    <div className="tag-editor">
      {archived ? (
        <h2>Tags</h2>
      ) : (
        <label htmlFor="library-item-tag-input">Tags</label>
      )}
      {!archived && (
        <div
          className="tag-subtype-controls"
          role="group"
          aria-label="Note subtypes"
        >
          {LIBRARY_NOTE_SUBTYPES.map((subtype) => {
            const selected = libraryNoteSubtypes(item.kind, tags).includes(
              subtype,
            );
            return (
              <button
                key={subtype}
                type="button"
                className={selected ? "tag-chip selected" : "tag-chip"}
                aria-pressed={selected}
                disabled={
                  !canEdit || (item.kind === "Link" && subtype === "link")
                }
                onClick={() => toggleSubtype(subtype)}
              >
                {subtype}
              </button>
            );
          })}
        </div>
      )}
      <div className="tag-chips" role="group" aria-label="Selected tags">
        {tags.map((tag) => (
          <span className="tag-chip" key={tag}>
            {tag}
            {!archived && (
              <button
                type="button"
                disabled={!canEdit}
                aria-label={`Remove tag ${tag}`}
                onClick={() => removeTag(tag)}
              >
                ×
              </button>
            )}
          </span>
        ))}
      </div>
      {!archived && (
        <>
          <div className="tag-input-row">
            <input
              id="library-item-tag-input"
              ref={tagInputRef}
              value={tagInput}
              disabled={!canEdit}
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
              disabled={!canEdit}
            >
              Add tag
            </button>
          </div>
          <p id="library-item-tags-help" className="form-note" role="status">
            {tagMessage ?? "Tags are lowercase, up to 40 characters each."}
          </p>
        </>
      )}
    </div>
  );

  return (
    <>
      <article id="source-note" className="library-detail library-editor">
        <Link className="detail-link" href={backHref}>
          <ArrowLeft size={16} aria-hidden="true" />
          {archived ? "Back to Archive" : "Back to Library"}
        </Link>
        <div className="library-editor-heading">
          <div>
            {(archived || review || !note) && (
              <p className="eyebrow">
                {archived ? "Archived" : review ? "Review item" : "Saved link"}
              </p>
            )}
            {note && titleEditing ? (
              <>
                <h1 className="sr-only">{item.title}</h1>
                {titleField}
              </>
            ) : (
              <div className="library-note-field-heading">
                <h1
                  ref={heading}
                  tabIndex={-1}
                  className={
                    canEditNote ? "library-inline-clickable" : undefined
                  }
                  onClick={
                    canEditNote
                      ? (event) => {
                          if (isInlineEditClick(event)) beginEdit("title");
                        }
                      : undefined
                  }
                >
                  {item.title}
                </h1>
                {canEditNote && (
                  <button
                    type="button"
                    className="icon-button library-inline-edit-button"
                    aria-label="Edit title"
                    title="Edit title"
                    ref={(node) => {
                      editControls.current.title = node;
                    }}
                    onClick={() => beginEdit("title")}
                  >
                    <Pencil size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
          </div>
          {editing ? (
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
                  disabled={blocked || invalidTitle}
                  onClick={() => void save(true)}
                >
                  Done
                </button>
              </div>
            </div>
          ) : !archived && !note ? (
            <button
              type="button"
              className="button button-primary"
              disabled={blocked}
              onClick={() => beginEdit("title")}
            >
              Edit
            </button>
          ) : null}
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

        {editing && recovered && (
          <p className="form-note">Draft recovered from this tab.</p>
        )}
        {!note && titleEditing && (
          <>
            {titleField}
            {attachmentPicker}
          </>
        )}
        {!bodyEditing && outline.length > 0 && (
          <details className="library-note-outline">
            <summary>Note outline</summary>
            <nav aria-label="Note headings">
              <ol>
                {outline.map((entry) => (
                  <li key={entry.id}>
                    <a href={`#${entry.id}`}>{entry.label}</a>
                  </li>
                ))}
              </ol>
            </nav>
          </details>
        )}
        {bodyEditing && draft ? (
          <MarkdownNoteEditor
            id="note-body"
            value={draft.fields.body}
            onChange={(value) => changeField("body", value)}
            disabled={Boolean(conflict)}
            autoFocus={lastField === "body"}
            attachmentPicker={attachmentPicker}
          />
        ) : note ? (
          <div
            className={canEditNote ? "library-editable-note-body" : undefined}
            onClick={
              canEditNote
                ? (event) => {
                    if (isInlineEditClick(event)) beginEdit("body");
                  }
                : undefined
            }
          >
            {canEditNote && (
              <button
                type="button"
                className="icon-button library-inline-edit-button library-body-edit-button"
                aria-label="Edit note text"
                title="Edit note text"
                ref={(node) => {
                  editControls.current.body = node;
                }}
                onClick={() => beginEdit("body")}
              >
                <Pencil size={16} aria-hidden="true" />
              </button>
            )}
            <MarkdownNoteRenderer body={item.body} />
          </div>
        ) : (
          <pre id="note-body" className="capture-raw">
            {item.body.split("\n").map((line, index, lines) => (
              <span id={`source-line-${index + 1}`} key={index}>
                <LinkifiedText text={line} />
                {index < lines.length - 1 ? "\n" : ""}
              </span>
            ))}
          </pre>
        )}
        {(note || !titleEditing) && item.originalUrl && (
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
        {editing && feedback.state === "error" && (
          <p className="form-note" role="alert">
            Couldn’t save. {feedback.text}
          </p>
        )}
      </article>
      {review && (
        <div className="library-source-link">
          <Link
            className="secondary-button"
            href={`/movement/review?item=${encodeURIComponent(item.id)}`}
          >
            Open in Movement Review
          </Link>
        </div>
      )}
      {preview && <LibraryItemPreview {...preview} editable={canEdit} />}
      <LibraryMediaGallery {...gallery} canReorder={canEdit} />
      {children}
      <footer className="library-detail library-note-footer">
        {feedback.state === "saved" && feedback.text && (
          <p className="form-note" role="status">
            {feedback.text}
          </p>
        )}
        {!editing && feedback.state === "error" && (
          <p className="form-note" role="alert">
            {feedback.text}
          </p>
        )}
        {(!archived || tags.length > 0) && tagEditor}
        <button
          ref={archiveControl}
          type="button"
          className="button button-ghost"
          disabled={blocked || editing}
          onClick={() => void changeStatus(archived ? "active" : "archived")}
        >
          {archived ? (
            <RotateCcw size={16} aria-hidden="true" />
          ) : (
            <Archive size={16} aria-hidden="true" />
          )}
          {archived ? "Restore" : "Archive"}
        </button>
      </footer>
    </>
  );
}
