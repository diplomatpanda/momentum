"use client";

import { X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "./camp-dialog";
import { SuccessToast, useSuccessToast } from "./success-toast";
import {
  archiveCapture,
  createCaptureRequestId,
  queuedCaptureNotice,
  type CaptureOutboxSyncResult,
} from "../lib/capture-outbox";
import { notifyLibraryCardsChanged } from "../lib/library-cards";
import {
  clearQuickCaptureDraft,
  readQuickCaptureDraft,
  writeQuickCaptureDraft,
  type QuickCaptureDraft,
  type QuickCaptureType,
} from "../lib/quick-capture-draft";
import {
  listQueuedQuickCaptures,
  quickCapturePayload,
  resetQuickCaptureConflict,
  saveQuickCapture,
  type QueuedQuickCapture,
  type QuickCaptureReceipt,
} from "../lib/quick-capture";
import type { useCaptureSync } from "./use-capture-sync";
import { refreshCurrentWeeklySelection } from "../lib/weekly-shortlist";

const labels: Record<QuickCaptureType, string> = {
  task: "Task",
  note: "Note",
  review: "Review",
  project: "Project",
  quest: "Quest",
  scratch: "Scratch",
};

function emptyDraft(): QuickCaptureDraft {
  return {
    text: "",
    context: "",
    selectedType: "scratch",
    more: false,
    selectionStart: 0,
    selectionEnd: 0,
    requestId: createCaptureRequestId(),
  };
}

function receiptMessage(receipt: QuickCaptureReceipt) {
  if (receipt.addToThisWeek) return "Task added to This Week";
  if (receipt.type === "note") return "Saved to Library";
  if (receipt.type === "review") return "Added to Review inbox";
  if (receipt.type === "scratch") return "Added to Scratch";
  return `Saved ${receipt.type}`;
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
export function QuickCapture({
  open,
  opener,
  onClose,
  replay,
  librarySync,
  syncQueued,
}: {
  open: boolean;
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
        void refreshCurrentWeeklySelection().catch(() => undefined);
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
              void refreshCurrentWeeklySelection().catch(() => undefined);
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
                      href={`/tasks?new=quest&sourceItemId=${encodeURIComponent(receipt.id)}`}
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
  opener,
  onClose,
  onSaved,
  onQueued,
  replay,
  librarySync,
  syncQueued,
}: {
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
    if (!saved) return emptyDraft();
    return {
      ...saved,
      selectedType: "scratch" as const,
      projectId: undefined,
      projectName: undefined,
      addToThisWeek: undefined,
    };
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState(false);
  const [queue, setQueue] = useState<QueuedQuickCapture[]>([]);
  const [retrying, setRetrying] = useState(false);
  const [multiple, setMultiple] = useState(false);
  const [lastSave, setLastSave] = useState<{
    requestId: string;
    receipt?: QuickCaptureReceipt;
    title: string;
  } | null>(null);
  const [savedCount, setSavedCount] = useState(0);
  const [duplicate, setDuplicate] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const current = useRef(draft);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const pending = useRef(false);
  const lastSavedRequestId = lastSave?.requestId;

  useEffect(() => {
    const value = draft.text.trim();
    let url: URL;
    try {
      url = new URL(value);
      if (!/^https?:$/.test(url.protocol)) throw new Error();
    } catch {
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch(`/api/library?q=${encodeURIComponent(value)}`, {
        signal: controller.signal,
      })
        .then((response) => (response.ok ? response.json() : null))
        .then(
          (
            result: {
              items?: Array<{
                id: string;
                title: string;
                originalUrl?: string | null;
              }>;
            } | null,
          ) => {
            const match = result?.items?.find(
              (item) =>
                item.originalUrl === url.href || item.originalUrl === value,
            );
            setDuplicate(match ? { id: match.id, title: match.title } : null);
          },
        )
        .catch(() => undefined);
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [draft.text]);

  const close = useCallback(() => {
    if (!pending.current) onClose();
  }, [onClose]);

  useEffect(() => {
    const viewport = window.visualViewport;
    const dialog = textArea.current?.closest("dialog");
    if (!viewport || !dialog) return;
    const update = () => {
      const reduced = viewport.height < document.documentElement.clientHeight;
      dialog.toggleAttribute("data-visual-viewport", reduced);
      dialog.style.setProperty(
        "--capture-viewport-height",
        `${viewport.height}px`,
      );
      dialog.style.setProperty(
        "--capture-viewport-top",
        `${viewport.offsetTop}px`,
      );
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, []);

  useEffect(() => {
    if (lastSavedRequestId) textArea.current?.focus();
  }, [lastSavedRequestId]);

  useEffect(() => {
    const field = textArea.current;
    if (!field) return;
    field.setSelectionRange(
      current.current.selectionStart,
      current.current.selectionEnd,
    );
    const rememberSelection = () => {
      const previous = current.current;
      if (!previous.text && !previous.context) return;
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
  }, []);

  useEffect(() => {
    let live = true;
    void listQueuedQuickCaptures().then((records) => {
      if (!live) return;
      setQueue(records);
      if (replay?.acknowledged.length) {
        setLastSave((current) => {
          if (!current || current.receipt) return current;
          const acknowledged = replay.acknowledged.find(
            (entry) => entry.requestId === current.requestId,
          );
          return acknowledged
            ? { ...current, receipt: acknowledged.receipt }
            : current;
        });
      }
      const id = current.current.requestId;
      const acknowledged =
        replay?.acknowledged.some((item) => item.requestId === id) ||
        librarySync?.acknowledged.some(({ record }) => record.requestId === id);
      if (!pending.current && acknowledged) {
        current.current = emptyDraft();
        setDraft(current.current);
        setError("");
      }
    });
    return () => {
      live = false;
    };
  }, [replay, librarySync, saving]);

  function write(next: QuickCaptureDraft, expectedRequestId?: string) {
    const previous = current.current;
    current.current = next;
    setDraft(next);
    setStorageError(
      !(next.text || next.context
        ? writeQuickCaptureDraft(next, false, expectedRequestId)
        : clearQuickCaptureDraft(previous.requestId)),
    );
  }

  function edit(patch: Partial<QuickCaptureDraft>) {
    if (patch.text !== undefined) setDuplicate(null);
    write({
      ...current.current,
      ...patch,
      requestId: createCaptureRequestId(),
      kind: undefined,
      submissionType: undefined,
    });
    setError("");
  }

  function restore(failure: QueuedQuickCapture) {
    write({
      ...emptyDraft(),
      text: failure.text,
      context: failure.context,
      rejected: {
        requestId: failure.requestId,
        type: failure.type,
        linked: Boolean(failure.recoverableProject || failure.projectId),
      },
    });
    setError("");
    window.requestAnimationFrame(() => {
      textArea.current?.focus();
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
    const type = "scratch" as const;
    if (pending.current || !current.current.text.trim()) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      const previous = current.current;
      const payload = quickCapturePayload(previous, type);
      const legacy =
        previous.submissionType === type
          ? undefined
          : (await listQueuedQuickCaptures()).find(
              (record) => record.requestId === previous.requestId,
            );
      const submittedType =
        previous.submissionType ??
        legacy?.type ??
        (previous.kind === "Review" ? "review" : undefined);
      const olderSubmission = submittedType && submittedType !== type;
      const rejectedLegacy =
        legacy?.status === "rejected" ||
        (!legacy && previous.rejected?.requestId === previous.requestId);
      if (olderSubmission && !rejectedLegacy) {
        setError(
          legacy
            ? "This capture is already queued. Use Retry sync to finish it."
            : "This draft was already submitted. Edit it to save a new Scratch item.",
        );
        return;
      }
      const submitted = {
        ...previous,
        requestId: olderSubmission
          ? createCaptureRequestId()
          : previous.requestId,
        submissionType: type,
        kind: "Scratch" as const,
        rejected:
          olderSubmission && legacy?.status === "rejected"
            ? {
                type: legacy.type,
                requestId: legacy.requestId,
                linked: Boolean(legacy.recoverableProject || legacy.projectId),
              }
            : previous.rejected,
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
        if (multiple) {
          const next = emptyDraft();
          current.current = next;
          setDraft(next);
          setStorageError(false);
          setLastSave({
            requestId: submitted.requestId,
            receipt,
            title:
              submitted.text.split(/\r?\n/, 1)[0]?.trim() || "Untitled capture",
          });
          setSavedCount((count) => count + 1);
        } else {
          onClose();
        }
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
      setSaving(false);
    }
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
          <p className="form-note">Saves to Scratch</p>
          <div className="compact-capture-field">
            <label htmlFor="capture-input">Text or URL</label>
            <textarea
              id="capture-input"
              ref={textArea}
              rows={6}
              value={draft.text}
              disabled={Boolean(saving)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault();
                  void save();
                }
              }}
              onChange={(event) =>
                edit({
                  text: event.target.value,
                  selectionStart: event.target.selectionStart,
                  selectionEnd: event.target.selectionEnd,
                })
              }
            />
          </div>
          <div className="compact-capture-field">
            <label htmlFor="capture-context">Context (optional)</label>
            <textarea
              id="capture-context"
              rows={2}
              value={draft.context}
              disabled={Boolean(saving)}
              onChange={(event) => edit({ context: event.target.value })}
            />
          </div>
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
          {duplicate && (
            <aside className="compact-capture-duplicate" role="status">
              <strong>Already in Library</strong>
              <span>{duplicate.title}</span>
              <Link
                href={`/library/${encodeURIComponent(duplicate.id)}`}
                onClick={close}
              >
                Open existing
              </Link>
              <button
                type="button"
                className="link-button"
                onClick={() => setDuplicate(null)}
              >
                Save another
              </button>
            </aside>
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
                          Boolean(draft.text || draft.context)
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
        <div className="compact-capture-footer">
          {lastSave && (
            <p className="form-note" role="status" key={lastSave.requestId}>
              Capture {savedCount}: <strong>{lastSave.title}</strong>.{" "}
              {lastSave.receipt ? (
                <>
                  Added to Scratch.{" "}
                  <Link
                    href={receiptLink(lastSave.receipt).href}
                    onClick={close}
                  >
                    Open Scratch
                  </Link>
                </>
              ) : (
                "Queued offline. Ready for another capture."
              )}
              {" · Ctrl/Cmd+Enter to save"}
            </p>
          )}
          <label className="repeat-create-toggle">
            <input
              type="checkbox"
              checked={multiple}
              disabled={saving}
              onChange={(event) => setMultiple(event.target.checked)}
            />
            Create multiple
          </label>
          <div className="compact-capture-actions">
            <button
              type="submit"
              className="primary-button"
              aria-label="Save"
              disabled={!draft.text.trim() || Boolean(saving)}
            >
              {saving ? "Saving Scratch…" : "Save to Scratch"}{" "}
              <span className="capture-shortcut">(Ctrl/Cmd+Enter)</span>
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
        </div>
        {saving && (
          <p className="sr-only" role="status">
            Saving Scratch…
          </p>
        )}
      </form>
    </Dialog>
  );
}
