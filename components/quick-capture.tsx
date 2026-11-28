"use client";

import { X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
} from "react";
import { Dialog } from "./camp-dialog";
import { SuccessToast, useSuccessToast } from "./success-toast";
import {
  archiveCapture,
  createCaptureRequestId,
  listCaptureOutbox,
  queuedCaptureNotice,
  type CaptureOutboxSyncResult,
} from "../lib/capture-outbox";
import { notifyLibraryCardsChanged } from "../lib/library-cards";
import {
  clearQuickCaptureDraft,
  quickCaptureTypes,
  readQuickCaptureDraft,
  writeQuickCaptureDraft,
  type QuickCaptureDraft,
  type QuickCaptureType,
} from "../lib/quick-capture-draft";
import {
  libraryQuickCaptureType,
  listQueuedQuickCaptures,
  quickCapturePayload,
  resetQuickCaptureConflict,
  saveQuickCapture,
  type QueuedQuickCapture,
  type QuickCaptureReceipt,
} from "../lib/quick-capture";
import type { useCaptureSync } from "./use-capture-sync";
import { currentWeeklyUrl, weeklyChangeEvent } from "../lib/weekly-shortlist";

const labels: Record<QuickCaptureType, string> = {
  task: "Task",
  note: "Note",
  review: "Review",
  project: "Project",
  quest: "Quest",
  scratch: "Scratch",
};

function emptyDraft(
  selectedType: QuickCaptureType = "scratch",
): QuickCaptureDraft {
  return {
    text: "",
    context: "",
    selectedType,
    more: false,
    selectionStart: 0,
    selectionEnd: 0,
    requestId: createCaptureRequestId(),
  };
}

function titleType(type: QuickCaptureType) {
  return type === "task" || type === "quest" || type === "project";
}

function normalizeDraftForType(
  draft: QuickCaptureDraft,
  type: QuickCaptureType,
): QuickCaptureDraft {
  if (!titleType(type) || !/[\r\n]/.test(draft.text)) return draft;
  const lines = draft.text.split(/\r\n?|\n/);
  const firstIndex = lines.findIndex((line) => line.trim());
  if (firstIndex < 0) return draft;
  const title = lines[firstIndex].trim();
  const rest = [...lines.slice(0, firstIndex), ...lines.slice(firstIndex + 1)];
  const notes = [rest.join("\n").trim(), draft.context.trim()]
    .filter(Boolean)
    .join("\n\n");
  return {
    ...draft,
    text: title,
    context: notes,
    selectionStart: Math.min(draft.selectionStart, title.length),
    selectionEnd: Math.min(draft.selectionEnd, title.length),
  };
}

function receiptMessage(receipt: QuickCaptureReceipt) {
  if (receipt.addToThisWeek) return "Task added to This Week";
  if (receipt.type === "note") return "Saved to Library";
  if (receipt.type === "review") return "Added to Review inbox";
  if (receipt.type === "scratch") return "Added to Scratch";
  return `Saved ${receipt.type}`;
}

async function refreshWeeklyCapture() {
  const response = await fetch(currentWeeklyUrl, { cache: "no-store" });
  if (!response.ok) return;
  const { week } = await response.json();
  if (week)
    window.dispatchEvent(new CustomEvent(weeklyChangeEvent, { detail: week }));
}

function receiptLink({ type, id }: QuickCaptureReceipt) {
  const key = encodeURIComponent(id);
  switch (type) {
    case "note":
      return { href: `/library/${key}`, label: "Open saved item" };
    case "review":
      return {
        href: `/movement/review?item=${key}`,
        label: "Open review item",
      };
    case "task":
      return { href: `/tasks/${key}`, label: "Open task" };
    case "project":
      return { href: `/quests/projects/${key}`, label: "Open project" };
    case "quest":
      return { href: `/quests/${key}`, label: "Open quest" };
    case "scratch":
      return { href: `/scratch#scratch-${key}`, label: "Open Scratch" };
  }
}

type Replay = ReturnType<typeof useCaptureSync>["replay"];
type SyncQueued = ReturnType<typeof useCaptureSync>["drain"];
type ProjectChoice = { id: string; name: string; state?: string };

export function QuickCapture({
  open,
  preferredType,
  opener,
  onClose,
  replay,
  librarySync,
  syncQueued,
}: {
  open: boolean;
  preferredType?: QuickCaptureType;
  opener: HTMLElement | null;
  onClose: () => void;
  replay: Replay;
  librarySync: CaptureOutboxSyncResult | null;
  syncQueued: SyncQueued;
}) {
  const router = useRouter();
  const [notice, showNotice] = useSuccessToast();
  const [receipts, setReceipts] = useState<QuickCaptureReceipt[]>([]);
  const [queued, setQueued] = useState(false);
  const [undoError, setUndoError] = useState(false);
  const undoing = useRef(false);

  useEffect(() => {
    if (!replay?.acknowledged.length) return;
    const next = replay.acknowledged.map(({ receipt }) => receipt);
    const timer = window.setTimeout(() => {
      setReceipts((current) => [
        ...current.filter(
          (item) =>
            !next.some(({ id, type }) => id === item.id && type === item.type),
        ),
        ...next,
      ]);
      setQueued(false);
      if (next.some((receipt) => receipt.addToThisWeek)) {
        void refreshWeeklyCapture().catch(() => undefined);
      }
      if (
        next.some(
          ({ libraryVersion, type }) =>
            libraryVersion === undefined || type === "scratch",
        )
      )
        router.refresh();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [replay, router]);

  async function undo(receipt: QuickCaptureReceipt) {
    if (undoing.current) return;
    undoing.current = true;
    setUndoError(false);
    try {
      await archiveCapture(receipt.id, receipt.libraryVersion);
      setReceipts((current) =>
        current.filter((item) => item.id !== receipt.id),
      );
      notifyLibraryCardsChanged();
      router.refresh();
    } catch {
      setUndoError(true);
    } finally {
      undoing.current = false;
    }
  }

  return (
    <>
      {open && (
        <QuickCaptureDialog
          preferredType={preferredType}
          opener={opener}
          onClose={onClose}
          replay={replay}
          librarySync={librarySync}
          syncQueued={syncQueued}
          onQueued={() => setQueued(true)}
          onSaved={(receipt) => {
            setReceipts([receipt]);
            setUndoError(false);
            setQueued(false);
            showNotice(receiptMessage(receipt));
            if (receipt.addToThisWeek) {
              void refreshWeeklyCapture().catch(() => undefined);
            }
            if (
              receipt.libraryVersion === undefined ||
              receipt.type === "scratch"
            )
              router.refresh();
            if (receipt.libraryVersion !== undefined)
              notifyLibraryCardsChanged();
          }}
        />
      )}
      {notice && <SuccessToast message={notice} />}
      {(queued || receipts.length > 0) && (
        <div className="toast quick-capture-receipts">
          <div aria-live="polite">
            {queued && <p role="status">{queuedCaptureNotice}</p>}
            {undoError && <p role="alert">Could not undo. Try again.</p>}
            {receipts.map((receipt) => {
              const link = receiptLink(receipt);
              return (
                <div
                  className="quick-capture-receipt"
                  key={receipt.type + receipt.id}
                >
                  <span>{receiptMessage(receipt)}</span>
                  <Link href={link.href} className="toast-undo">
                    {link.label}
                  </Link>
                  {receipt.type === "note" && (
                    <Link
                      href={`/quests?new=quest&sourceItemId=${encodeURIComponent(receipt.id)}`}
                      className="toast-undo"
                    >
                      Make task
                    </Link>
                  )}
                  {receipt.libraryVersion === 1 && (
                    <button
                      type="button"
                      className="toast-undo"
                      onClick={() => void undo(receipt)}
                    >
                      Undo
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Dismiss notification"
            onClick={() => {
              setReceipts([]);
              setQueued(false);
              setUndoError(false);
            }}
          >
            <X size={15} />
          </button>
        </div>
      )}
    </>
  );
}

function QuickCaptureDialog({
  preferredType,
  opener,
  onClose,
  onSaved,
  onQueued,
  replay,
  librarySync,
  syncQueued,
}: {
  preferredType?: QuickCaptureType;
  opener: HTMLElement | null;
  onClose: () => void;
  onSaved: (receipt: QuickCaptureReceipt) => void;
  onQueued: () => void;
  replay: Replay;
  librarySync: CaptureOutboxSyncResult | null;
  syncQueued: SyncQueued;
}) {
  const [draft, setDraft] = useState(() => {
    const saved = readQuickCaptureDraft();
    const type = saved?.selectedType ?? preferredType ?? ("scratch" as const);
    return normalizeDraftForType(saved ?? emptyDraft(type), type);
  });
  const [saving, setSaving] = useState<QuickCaptureType | null>(null);
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState(false);
  const [queue, setQueue] = useState<QueuedQuickCapture[]>([]);
  const [retrying, setRetrying] = useState(false);
  const [projects, setProjects] = useState<ProjectChoice[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsError, setProjectsError] = useState(false);
  const [projectRetry, setProjectRetry] = useState(0);
  const current = useRef(draft);
  const input = useRef<HTMLInputElement>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const pending = useRef(false);
  const projectsRequested = useRef(false);
  const selectedType = draft.selectedType ?? preferredType ?? "scratch";

  useEffect(() => {
    if (selectedType !== "task" && selectedType !== "quest") return;
    if (projectsRequested.current) return;
    let live = true;
    setProjectsLoading(true);
    setProjectsError(false);
    void fetch("/api/projects?view=choices", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Project choices unavailable");
        const body = (await response.json()) as {
          projects?: ProjectChoice[];
        };
        if (!Array.isArray(body.projects))
          throw new Error("Project choices unavailable");
        return body.projects.filter(
          (project) =>
            typeof project?.id === "string" &&
            typeof project?.name === "string",
        );
      })
      .then((choices) => {
        if (live) {
          projectsRequested.current = true;
          setProjects(choices);
        }
      })
      .catch(() => {
        if (live) {
          projectsRequested.current = false;
          setProjectsError(true);
        }
      })
      .finally(() => {
        if (live) setProjectsLoading(false);
      });
    return () => {
      live = false;
    };
  }, [selectedType, projectRetry]);

  const availableProjects = projects.filter(
    (project) => selectedType === "quest" || project.state !== "done",
  );

  const close = useCallback(() => {
    if (!pending.current) onClose();
  }, [onClose]);

  useEffect(() => {
    const field = input.current ?? textArea.current;
    if (!field) return;
    field.setSelectionRange(
      current.current.selectionStart,
      current.current.selectionEnd,
    );
    const rememberSelection = () => {
      const previous = current.current;
      if (
        !previous.text &&
        !previous.context &&
        !previous.projectId &&
        !previous.addToThisWeek
      )
        return;
      const next = {
        ...previous,
        selectionStart: field.selectionStart ?? 0,
        selectionEnd: field.selectionEnd ?? 0,
      };
      current.current = next;
      writeQuickCaptureDraft(next, true);
    };
    field.addEventListener("select", rememberSelection);
    window.addEventListener("pagehide", rememberSelection);
    return () => {
      field.removeEventListener("select", rememberSelection);
      window.removeEventListener("pagehide", rememberSelection);
    };
  }, [selectedType]);

  useEffect(() => {
    let live = true;
    void listQueuedQuickCaptures().then((records) => {
      if (!live) return;
      setQueue(records);
      const id = current.current.requestId;
      const acknowledged =
        replay?.acknowledged.some((item) => item.requestId === id) ||
        librarySync?.acknowledged.some(({ record }) => record.requestId === id);
      if (!pending.current && acknowledged) {
        current.current = emptyDraft(preferredType ?? "scratch");
        setDraft(current.current);
        setError("");
      }
    });
    return () => {
      live = false;
    };
  }, [preferredType, replay, librarySync, saving]);

  function write(next: QuickCaptureDraft, expectedRequestId?: string) {
    const previous = current.current;
    current.current = next;
    setDraft(next);
    setStorageError(
      !(next.text || next.context || next.projectId || next.addToThisWeek
        ? writeQuickCaptureDraft(next, false, expectedRequestId)
        : clearQuickCaptureDraft(previous.requestId)),
    );
  }

  function edit(patch: Partial<QuickCaptureDraft>) {
    write({
      ...current.current,
      ...patch,
      requestId: createCaptureRequestId(),
      submissionType: undefined,
    });
    setError("");
  }

  function changeType(type: QuickCaptureType) {
    const next = titleType(type)
      ? normalizeDraftForType(current.current, type)
      : current.current;
    edit({
      selectedType: type,
      text: next.text,
      context: next.context,
      selectionStart: next.selectionStart,
      selectionEnd: next.selectionEnd,
    });
  }

  function restore(failure: QueuedQuickCapture) {
    const projectId = failure.projectId;
    const projectName = failure.projectName;
    write({
      ...emptyDraft(failure.type),
      text: failure.text,
      context: failure.context,
      projectId,
      projectName,
      addToThisWeek: failure.addToThisWeek,
      rejected: {
        requestId: failure.requestId,
        type: failure.type,
        linked: Boolean(failure.recoverableProject || projectId),
      },
    });
    setError("");
    window.requestAnimationFrame(() => {
      (input.current ?? textArea.current)?.focus();
    });
  }

  async function retry(item: QueuedQuickCapture) {
    if (retrying) return;
    if (!navigator.onLine) {
      setError("Reconnect to sync queued captures.");
      return;
    }
    setError("");
    setRetrying(true);
    try {
      await resetQuickCaptureConflict(item);
      await syncQueued();
    } catch {
      setError("Could not retry this capture. Try again.");
    } finally {
      setRetrying(false);
    }
  }

  async function save() {
    const type = current.current.selectedType ?? preferredType ?? "scratch";
    if (pending.current || !current.current.text.trim()) return;
    pending.current = true;
    setSaving(type);
    setError("");
    try {
      const previous = current.current;
      const payload = quickCapturePayload(previous, type);
      // Drafts saved before the type buttons shipped may still be in the Library queue.
      const legacy = previous.submissionType
        ? undefined
        : (await listCaptureOutbox().catch(() => [])).find(
            (record) => record.requestId === previous.requestId,
          );
      const legacyType = libraryQuickCaptureType(legacy?.kind);
      if (legacy && legacy.status !== "rejected" && type !== legacyType)
        throw new Error(
          "This draft is already queued. Let it sync before saving a different type.",
        );
      const submitted = {
        ...previous,
        requestId:
          previous.submissionType && previous.submissionType !== type
            ? createCaptureRequestId()
            : previous.requestId,
        submissionType: type,
        kind:
          type === "review"
            ? ("Review" as const)
            : type === "scratch"
              ? ("Scratch" as const)
              : undefined,
        rejected:
          previous.rejected ??
          (legacy?.status === "rejected"
            ? {
                type: legacyType,
                requestId: legacy.requestId,
              }
            : undefined),
      };
      write(submitted, previous.requestId);
      const { result, receipt, linked } = await saveQuickCapture(
        submitted,
        type,
        payload,
      );
      if (receipt || (result.status === "deferred" && result.durable)) {
        clearQuickCaptureDraft(submitted.requestId);
        if (receipt) onSaved(receipt);
        else onQueued();
        onClose();
      } else if (result.status !== "saved") {
        if (result.status === "rejected" && result.durable)
          write(
            {
              ...submitted,
              rejected: {
                type,
                requestId: result.requestId,
                linked: linked === true,
              },
            },
            submitted.requestId,
          );
        setError(
          result.message +
            (result.status === "rejected"
              ? " Edit the draft before saving again."
              : ""),
        );
      }
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not save this capture.",
      );
    } finally {
      pending.current = false;
      setSaving(null);
    }
  }

  function pasteSingleLineTitle(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text");
    if (!pasted.includes("\n") && !pasted.includes("\r")) return;
    event.preventDefault();
    const lines = pasted.split(/\r\n?|\n/);
    const firstIndex = lines.findIndex((line) => line.trim());
    const first = firstIndex < 0 ? "" : lines[firstIndex].trim();
    const rest =
      firstIndex < 0
        ? lines
        : [...lines.slice(0, firstIndex), ...lines.slice(firstIndex + 1)];
    edit({
      text: first ?? "",
      context: [rest.join("\n").trim(), current.current.context.trim()]
        .filter(Boolean)
        .join("\n\n"),
      selectionStart: (first ?? "").length,
      selectionEnd: (first ?? "").length,
    });
  }

  return (
    <Dialog
      title="Quick capture"
      opener={opener}
      onClose={close}
      initialFocus="#capture-input"
      compactCapture
    >
      <form
        className="capture-form compact-capture-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="compact-capture-body">
          <fieldset className="compact-capture-type" disabled={Boolean(saving)}>
            <legend>Type</legend>
            <div className="compact-capture-type-options">
              {quickCaptureTypes.map((type) => (
                <label className="compact-capture-type-option" key={type}>
                  <input
                    type="radio"
                    name="capture-type"
                    value={type}
                    checked={selectedType === type}
                    onChange={() => changeType(type)}
                  />
                  <span>{labels[type]}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="compact-capture-field">
            <label htmlFor="capture-input">
              {selectedType === "task" || selectedType === "quest"
                ? "Title"
                : selectedType === "project"
                  ? "Name"
                  : "Text or URL"}
            </label>
            {selectedType === "task" ||
            selectedType === "quest" ||
            selectedType === "project" ? (
              <input
                id="capture-input"
                ref={input}
                type="text"
                value={draft.text.split(/\r\n?|\n/)[0] ?? ""}
                disabled={Boolean(saving)}
                onPaste={pasteSingleLineTitle}
                onChange={(event) =>
                  edit({
                    text: event.target.value,
                    selectionStart: event.target.selectionStart ?? 0,
                    selectionEnd: event.target.selectionEnd ?? 0,
                  })
                }
              />
            ) : (
              <textarea
                id="capture-input"
                ref={textArea}
                rows={3}
                value={draft.text}
                disabled={Boolean(saving)}
                onChange={(event) =>
                  edit({
                    text: event.target.value,
                    selectionStart: event.target.selectionStart,
                    selectionEnd: event.target.selectionEnd,
                  })
                }
              />
            )}
          </div>
          <div className="compact-capture-field">
            <label htmlFor="capture-context">
              {selectedType === "task" || selectedType === "quest"
                ? "Notes (optional)"
                : selectedType === "project"
                  ? "Description (optional)"
                  : "Context (optional)"}
            </label>
            <textarea
              id="capture-context"
              rows={2}
              value={draft.context}
              disabled={Boolean(saving)}
              onChange={(event) => edit({ context: event.target.value })}
            />
          </div>
          {(selectedType === "task" || selectedType === "quest") && (
            <div className="compact-capture-field compact-capture-project">
              <label htmlFor="capture-project">Project (optional)</label>
              <select
                id="capture-project"
                value={draft.projectId ?? ""}
                disabled={Boolean(saving) || projectsLoading}
                onChange={(event) => {
                  const project = projects.find(
                    (choice) => choice.id === event.target.value,
                  );
                  edit({
                    projectId: project?.id || undefined,
                    projectName: project?.name || undefined,
                  });
                }}
              >
                <option value="">No project</option>
                {draft.projectId &&
                  !availableProjects.some(
                    (project) => project.id === draft.projectId,
                  ) && (
                    <option value={draft.projectId}>
                      {draft.projectName ||
                        `Selected project (${draft.projectId})`}
                    </option>
                  )}
                {availableProjects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
              {projectsLoading && (
                <span className="form-note">Loading projects…</span>
              )}
              {projectsError && (
                <span className="form-note" role="status">
                  Projects are unavailable.{" "}
                  {draft.projectId
                    ? "Your selected project stays with this capture."
                    : "You can save without a project."}{" "}
                  <button
                    type="button"
                    className="inline-button"
                    onClick={() => setProjectRetry((value) => value + 1)}
                  >
                    Retry
                  </button>
                </span>
              )}
            </div>
          )}
          {selectedType === "task" && (
            <label className="compact-capture-week">
              <input
                type="checkbox"
                checked={draft.addToThisWeek === true}
                disabled={Boolean(saving)}
                onChange={(event) =>
                  edit({ addToThisWeek: event.target.checked || undefined })
                }
              />
              Add to This Week
            </label>
          )}
          {error && (
            <p role="alert" className="form-note">
              {error}
            </p>
          )}
          {storageError && (
            <p role="alert" className="form-note">
              This browser could not keep the draft on this device.
            </p>
          )}
          {queue.length > 0 && (
            <details className="compact-capture-recovery">
              <summary>
                {queue.some((item) => item.status !== "pending")
                  ? "Captures that need attention"
                  : "Queued captures"}{" "}
                ({queue.length})
              </summary>
              <ul>
                {queue.map((item) => (
                  <li key={item.type + item.requestId}>
                    <strong>
                      {labels[item.type]} ·{" "}
                      {item.text.split(/\r?\n/)[0].slice(0, 96)}
                    </strong>
                    <p>{item.message}</p>
                    {item.status === "rejected" ? (
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={
                          Boolean(saving) ||
                          Boolean(
                            draft.text || draft.context || draft.projectId,
                          )
                        }
                        onClick={() => restore(item)}
                      >
                        Edit draft
                      </button>
                    ) : (
                      (item.status === "pending" ||
                        item.type === "task" ||
                        item.type === "note" ||
                        item.type === "review") && (
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={retrying || Boolean(saving)}
                          onClick={() => void retry(item)}
                        >
                          Retry sync
                        </button>
                      )
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <div className="compact-capture-actions">
          <button
            type="submit"
            className="primary-button"
            disabled={!draft.text.trim() || Boolean(saving)}
          >
            {saving ? `Saving ${labels[saving]}…` : "Save"}
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={Boolean(saving)}
            onClick={close}
          >
            Cancel
          </button>
        </div>
        {saving && (
          <p className="sr-only" role="status">
            Saving {labels[saving].toLowerCase()}…
          </p>
        )}
      </form>
    </Dialog>
  );
}
