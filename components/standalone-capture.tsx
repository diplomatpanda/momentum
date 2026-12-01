"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { readShareDraft, removeShareDraft } from "../lib/share-draft";
import {
  archiveCapture,
  CaptureArchiveConflictError,
  CaptureOutboxConflictError,
  createCaptureRequestId,
  discardCaptureFromOutbox,
  type CaptureOutboxRecord,
  listCaptureOutbox,
  retryCaptureFromOutbox,
  submitCapture,
} from "../lib/capture-outbox";
import {
  listTaskOutbox,
  retryTaskFromOutbox,
  submitTaskCapture,
  syncTaskOutbox,
  type TaskOutboxRecord,
  type TaskReceipt,
} from "../lib/task-outbox";
import {
  captureAcknowledgement,
  captureSyncDisposition,
  interpretCaptureSubmission,
} from "../lib/capture-transition";
import { useCamp } from "./camp";
import { useOfflineShellReady } from "./use-offline-shell-ready";
import type { CaptureKind } from "../lib/library-kinds";
import {
  utf8ByteLength,
  CAPTURE_CONTEXT_MAX_BYTES,
  CAPTURE_TEXT_MAX_BYTES,
} from "../lib/capture-contract";
import {
  clearQuickCaptureDraft,
  readQuickCaptureDraft,
  writeQuickCaptureDraft,
} from "../lib/quick-capture-draft";

const emptyDraft = {
  text: "",
  context: "",
  requestKey: null as string | null,
  kind: undefined as CaptureKind | undefined,
};
const undoStorageKey = "momentum:standalone-capture-undo";

type CaptureUndoTarget = { id: string; version: number; kind?: CaptureKind };

function withoutTracking(url: URL) {
  const clean = new URL(url.href);
  for (const key of [...clean.searchParams.keys()])
    if (/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$)/i.test(key))
      clean.searchParams.delete(key);
  return clean.href;
}

function readUndoTarget(): CaptureUndoTarget | null {
  try {
    const raw = window.sessionStorage.getItem(undoStorageKey);
    if (!raw) return null;
    const target = JSON.parse(raw) as Partial<CaptureUndoTarget> | null;
    if (
      typeof target?.id !== "string" ||
      !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(target.id) ||
      typeof target.version !== "number" ||
      !Number.isSafeInteger(target.version) ||
      target.version < 1
    )
      return null;
    return {
      id: target.id,
      version: target.version,
      kind: target.kind === "Review" ? "Review" : undefined,
    };
  } catch {
    return null;
  }
}

function rememberUndoTarget(target: CaptureUndoTarget | null) {
  try {
    if (target)
      window.sessionStorage.setItem(undoStorageKey, JSON.stringify(target));
    else window.sessionStorage.removeItem(undoStorageKey);
  } catch {
    // The mounted capture can still offer Undo when session storage is blocked.
  }
}

export function StandaloneCapture({
  sharedFromAndroid = false,
  initialReview = false,
  initialTask = false,
}: {
  sharedFromAndroid?: boolean;
  initialReview?: boolean;
  initialTask?: boolean;
}) {
  const [draft, setDraft] = useState<typeof emptyDraft>({
    ...emptyDraft,
    kind: initialReview ? "Review" : undefined,
  });
  const { text, context, requestKey, kind } = draft;
  const edited = useRef(false);
  const replayedRequest = useRef<string | null>(null);
  const lastSubmittedRequest = useRef<string | null>(null);
  const [shareDraftId, setShareDraftId] = useState<string>();
  const [shareTitle, setShareTitle] = useState("");
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareSelectedText, setShareSelectedText] = useState("");
  const [lastShareAttempt, setLastShareAttempt] = useState<Date | null>(null);
  const [shareQueued, setShareQueued] = useState(false);
  const [duplicateShare, setDuplicateShare] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [showContext, setShowContext] = useState(false);
  const [selection, setSelection] = useState<[number, number]>([0, 0]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const restoredSelection = useRef(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<CaptureOutboxRecord[]>([]);
  const [storageError, setStorageError] = useState(false);
  const [savedCapture, setSavedCapture] = useState<CaptureUndoTarget | null>(
    null,
  );
  const [savedTask, setSavedTask] = useState<TaskReceipt | null>(null);
  const [taskConflict, setTaskConflict] = useState<TaskOutboxRecord | null>(
    null,
  );
  const [rejectedDraft, setRejectedDraft] =
    useState<CaptureOutboxRecord | null>(null);
  const { captureSyncResult, syncQueuedCaptures } = useCamp();
  const offlineShell = useOfflineShellReady();

  useEffect(() => {
    if (!sharedFromAndroid || !shareUrl) return;
    const controller = new AbortController();
    void fetch(`/api/library?q=${encodeURIComponent(shareUrl)}`, {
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
            (item) => item.originalUrl === shareUrl,
          );
          setDuplicateShare(
            match ? { id: match.id, title: match.title } : null,
          );
        },
      )
      .catch(() => undefined);
    return () => controller.abort();
  }, [shareUrl, sharedFromAndroid]);

  const ordinary = !sharedFromAndroid && !initialReview && !initialTask;
  const taskMode = initialTask;
  function persistContent(next: {
    text: string;
    context: string;
    kind?: CaptureKind;
  }) {
    edited.current = true;
    const id = ordinary ? createCaptureRequestId() : requestKey;
    setDraft({ ...next, kind: next.kind, requestKey: id });
    if (!ordinary || !id) return;
    const start = inputRef.current?.selectionStart ?? 0;
    const end = inputRef.current?.selectionEnd ?? start;
    if (!next.text && !next.context) {
      if (requestKey) setStorageError(!clearQuickCaptureDraft(requestKey));
      return;
    }
    setStorageError(
      !writeQuickCaptureDraft({
        ...next,
        more: showContext,
        selectionStart: start,
        selectionEnd: end,
        requestId: id,
      }),
    );
  }

  function rememberDetails(more: boolean) {
    setShowContext(more);
    if (ordinary && requestKey)
      setStorageError(
        !writeQuickCaptureDraft(
          {
            text,
            context,
            kind,
            more,
            selectionStart: selection[0],
            selectionEnd: selection[1],
            requestId: requestKey,
          },
          true,
        ),
      );
  }
  const refreshOutbox = useCallback(async () => {
    const records = await listCaptureOutbox();
    setOutbox(records);
    return records;
  }, []);

  useEffect(() => {
    let active = true;
    const shareId = sharedFromAndroid
      ? new URLSearchParams(window.location.search).get("draft")
      : null;
    void Promise.all([
      listCaptureOutbox().catch(() => []),
      listTaskOutbox().catch(() => []),
      shareId ? readShareDraft(shareId).catch(() => undefined) : undefined,
    ]).then(([records, taskRecords, sharedDraft]) => {
      if (!active) return;
      setOutbox(records);
      if (edited.current) return;
      if (taskMode) {
        const queuedTask = taskRecords.find(
          (record) =>
            record.status === "pending" ||
            record.status === "conflict" ||
            record.status === "rejected",
        );
        if (queuedTask) {
          lastSubmittedRequest.current = queuedTask.requestId;
          setDraft({
            text: queuedTask.title,
            context: queuedTask.notes ?? "",
            requestKey: queuedTask.requestId,
            kind: undefined,
          });
          setShowContext(Boolean(queuedTask.notes));
          setTaskConflict(queuedTask.status === "conflict" ? queuedTask : null);
          setStatus(
            queuedTask.status === "conflict"
              ? "This task needs a manual retry."
              : queuedTask.status === "rejected"
                ? "Task was rejected. Edit it and save again."
                : "A queued task is ready to retry.",
          );
        }
        return;
      }
      const savedOrdinary =
        !sharedFromAndroid && !initialReview ? readQuickCaptureDraft() : null;
      const candidates = sharedFromAndroid
        ? records.filter(
            (record) =>
              record.requestId === shareId ||
              record.originRequestId === shareId,
          )
        : initialReview
          ? records.filter((record) => record.kind === "Review")
          : savedOrdinary
            ? records.filter(
                (record) => record.requestId === savedOrdinary.requestId,
              )
            : records;
      const queued =
        candidates.find(
          (record) =>
            record.status === "pending" || record.status === "conflict",
        ) ?? candidates[0];
      if (queued) {
        lastSubmittedRequest.current = queued.requestId;
        if (shareId) setShareDraftId(shareId);
        setDraft({
          text: queued.text,
          context: queued.context ?? "",
          requestKey: queued.status === "rejected" ? null : queued.requestId,
          kind: queued.kind,
        });
        setShowContext(savedOrdinary?.more ?? Boolean(queued.context));
        if (savedOrdinary)
          setSelection([
            savedOrdinary.selectionStart,
            savedOrdinary.selectionEnd,
          ]);
        if (queued.status === "rejected") {
          setRejectedDraft(queued);
          setStatus("Capture was rejected. Edit the draft and save again.");
        } else {
          setStatus(
            queued.status === "conflict"
              ? "This capture needs a manual retry."
              : "A queued draft is ready to retry.",
          );
        }
      } else if (!sharedFromAndroid && !initialReview) {
        const saved = savedOrdinary;
        if (saved) {
          setDraft({
            text: saved.text,
            context: saved.context,
            requestKey: saved.requestId ?? null,
            kind: saved.kind,
          });
          setShowContext(saved.more);
          setSelection([saved.selectionStart, saved.selectionEnd]);
        } else {
          const previousCapture = readUndoTarget();
          if (previousCapture) {
            setSavedCapture(previousCapture);
            setStatus(
              previousCapture.kind === "Review"
                ? "Added to Review inbox."
                : "Saved to Library.",
            );
          }
        }
      } else if (shareId && sharedDraft) {
        const { text, url, title } = sharedDraft;
        const values = [
          text,
          url && !text?.includes(url) ? url : undefined,
        ].filter(Boolean);
        setShareDraftId(shareId);
        setShareTitle(title ?? "");
        setShareUrl(url ?? null);
        setShareSelectedText(text ?? "");
        setDraft({
          text: values.join("\n") || title || "",
          context: "",
          requestKey: shareId,
          kind: undefined,
        });
      }
    });
    return () => {
      active = false;
    };
  }, [initialReview, initialTask, sharedFromAndroid, taskMode]);

  useEffect(() => {
    if (!taskMode) return;
    let active = true;
    const drain = () => {
      if (!navigator.onLine) return;
      void syncTaskOutbox().then(async (result) => {
        if (!active) return;
        const acknowledgement = result.acknowledged.at(-1);
        if (acknowledgement) {
          setSavedTask(acknowledgement.task);
          setStatus("Queued task saved.");
        }
      });
    };
    drain();
    window.addEventListener("online", drain);
    return () => {
      active = false;
      window.removeEventListener("online", drain);
    };
  }, [taskMode]);
  useEffect(() => {
    if (
      edited.current ||
      restoredSelection.current ||
      !inputRef.current ||
      !text
    )
      return;
    restoredSelection.current = true;
    inputRef.current.setSelectionRange(selection[0], selection[1]);
  }, [selection, text]);

  const acknowledge = useCallback(
    (
      record: {
        requestId: string;
        text: string;
        context?: string;
        kind?: CaptureKind;
      },
      item: { id: string; version?: number },
    ) => {
      const matches =
        requestKey === record.requestId &&
        text === record.text &&
        (context || undefined) === record.context &&
        kind === record.kind;
      if (matches) clearQuickCaptureDraft(record.requestId);
      setDraft((current) => {
        if (current.requestKey !== record.requestId) return current;
        return matches
          ? { ...emptyDraft, kind: current.kind }
          : { ...current, requestKey: null };
      });
      const target = {
        id: item.id,
        version: item.version ?? 1,
        kind: record.kind,
      };
      rememberUndoTarget(target);
      setSavedCapture(target);
      setError(null);
      setShareQueued(false);
    },
    [context, kind, requestKey, text],
  );

  useEffect(() => {
    if (!captureSyncResult) return;
    let active = true;
    const activeId =
      requestKey ??
      (sharedFromAndroid
        ? new URLSearchParams(window.location.search).get("draft")
        : null);
    const acknowledgement = captureAcknowledgement(
      captureSyncResult,
      activeId,
      lastSubmittedRequest.current,
    );
    void listCaptureOutbox()
      .then((records) => {
        if (!active) return;
        setOutbox(records);
        if (acknowledgement || !requestKey) return;
        const disposition = captureSyncDisposition(
          captureSyncResult,
          requestKey,
          records,
        );
        if (disposition === "conflict") {
          setStatus("A queued capture needs a manual retry.");
        } else if (disposition === "rejected") {
          const rejected = records.find(
            (record) => record.requestId === requestKey,
          );
          if (rejected) {
            setRejectedDraft(rejected);
            setStatus("Capture was rejected. Edit the draft and save again.");
          }
        } else if (disposition === "queued") {
          setStatus(
            "Capture remains queued. Library has not confirmed the save.",
          );
        }
      })
      .catch(() => undefined);
    if (acknowledgement) {
      void Promise.resolve().then(() => {
        if (
          !active ||
          replayedRequest.current === acknowledgement.record.requestId
        )
          return;
        replayedRequest.current = acknowledgement.record.requestId;
        acknowledge(acknowledgement.record, acknowledgement.item);
        setStatus(
          acknowledgement.record.kind === "Review"
            ? "Added to Review inbox."
            : "Saved queued captures to Library.",
        );
      });
    }
    return () => {
      active = false;
    };
  }, [acknowledge, captureSyncResult, requestKey, sharedFromAndroid]);

  useEffect(() => {
    if (!sharedFromAndroid || !shareQueued || !requestKey) {
      return;
    }
    if (!navigator.onLine) return;
    const retryAt = Date.now() + 30_000;
    const timer = window.setTimeout(
      () => {
        setLastShareAttempt(new Date());
        void syncQueuedCaptures().then(() => refreshOutbox());
      },
      Math.max(0, retryAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [
    captureSyncResult,
    lastShareAttempt,
    refreshOutbox,
    requestKey,
    shareQueued,
    sharedFromAndroid,
    syncQueuedCaptures,
  ]);

  const conflict = outbox.find(
    (record) =>
      record.status === "conflict" &&
      (!sharedFromAndroid || record.requestId === requestKey),
  );
  const textBytes = utf8ByteLength(text);
  const contextBytes = utf8ByteLength(context);
  const captureNearLimit =
    textBytes > CAPTURE_TEXT_MAX_BYTES * 0.75 ||
    contextBytes > CAPTURE_CONTEXT_MAX_BYTES * 0.75;

  async function retryQueuedCapture() {
    if (!conflict || saving) return;
    setSaving(true);
    if (sharedFromAndroid) setLastShareAttempt(new Date());
    setError(null);
    setStatus("Retrying queued capture…");
    try {
      await retryCaptureFromOutbox(conflict.requestId);
      const result = await syncQueuedCaptures();
      if (
        result.storageUnavailable &&
        !result.acknowledged.some(
          ({ record }) => record.requestId === conflict.requestId,
        )
      ) {
        throw new Error("Capture queue is unavailable.");
      }
      const records = await refreshOutbox();
      const current = records.find(
        (record) => record.requestId === conflict.requestId,
      );
      const acknowledgement = result.acknowledged.find(
        ({ record }) => record.requestId === conflict.requestId,
      );
      if (current?.status === "conflict") {
        setStatus(
          "The server still reports a conflict. The draft is unchanged.",
        );
      } else if (acknowledgement) {
        acknowledge(acknowledgement.record, acknowledgement.item);
        setStatus("Queued capture saved to Library.");
      } else {
        setStatus(
          "This capture stays in the queue. Try again when Library is reachable.",
        );
      }
    } catch {
      setStatus(null);
      setError("Could not access the capture queue. Try again.");
    } finally {
      setSaving(false);
    }
  }

  function useCleanShareUrl() {
    if (!shareUrl) return;
    const clean = withoutTracking(new URL(shareUrl));
    setShareUrl(clean);
    setDraft((current) => ({
      ...current,
      text: current.text.replace(shareUrl, clean),
    }));
  }

  function appendShareContext() {
    if (!duplicateShare) return;
    const addition = shareSelectedText.trim();
    if (!addition) return;
    setDraft((current) => ({
      ...current,
      context: current.context.trim()
        ? `${current.context.trim()}\n${addition}`
        : addition,
    }));
    setShowContext(true);
    setDuplicateShare(null);
  }

  async function retryQueuedTask() {
    if (!taskConflict || saving) return;
    setSaving(true);
    setError(null);
    setStatus("Retrying queued task…");
    try {
      await retryTaskFromOutbox(taskConflict.requestId);
      const result = await syncTaskOutbox();
      const records = await listTaskOutbox();
      const current = records.find(
        (record) => record.requestId === taskConflict.requestId,
      );
      const acknowledgement = result.acknowledged.find(
        ({ record }) => record.requestId === taskConflict.requestId,
      );
      if (current?.status === "conflict") {
        setStatus(
          "The server still reports a conflict. The task is unchanged.",
        );
      } else if (acknowledgement) {
        setTaskConflict(null);
        setSavedTask(acknowledgement.task);
        setStatus("Task saved.");
      } else {
        setStatus("This task stays queued. Try again when Tasks is reachable.");
      }
    } catch {
      setStatus(null);
      setError("Could not access the task queue. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function handOffShare(id: string) {
    if (!shareDraftId) return;
    if (shareDraftId !== id) return;
    await removeShareDraft(shareDraftId).catch(() => undefined);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || saving) return;
    if (taskMode) {
      const id = requestKey ?? createCaptureRequestId();
      setSaving(true);
      setStatus(null);
      setError(null);
      setSavedTask(null);
      setTaskConflict(null);
      try {
        const outcome = await submitTaskCapture({
          requestId: id,
          title: text.trim(),
          notes: context.trim() ? context : undefined,
        });
        setDraft((current) => ({ ...current, requestKey: outcome.requestId }));
        if (outcome.status === "saved") {
          setSavedTask(outcome.task);
          setDraft({ ...emptyDraft });
          setStatus("Task saved.");
        } else {
          const records = await listTaskOutbox();
          setTaskConflict(
            outcome.status === "conflict"
              ? (records.find(
                  (record) => record.requestId === outcome.requestId,
                ) ?? null)
              : null,
          );
          setStatus(
            outcome.status === "deferred"
              ? "Queued on this device. Will save when connected."
              : outcome.message,
          );
        }
      } catch (caught) {
        setError(
          caught instanceof Error ? caught.message : "Task could not be saved.",
        );
      } finally {
        setSaving(false);
      }
      return;
    }
    if (
      rejectedDraft &&
      rejectedDraft.text === text &&
      (rejectedDraft.context ?? "") === context &&
      rejectedDraft.kind === kind
    ) {
      setError("Edit the rejected draft before saving it again.");
      setStatus("Capture was rejected. Edit the draft and save again.");
      return;
    }
    let id =
      rejectedDraft || !requestKey ? createCaptureRequestId() : requestKey;
    const previousRejectedId = rejectedDraft?.requestId;
    setRejectedDraft(null);
    lastSubmittedRequest.current = id;
    const record = {
      requestId: id,
      originRequestId: previousRejectedId ?? shareDraftId,
      text,
      context: context || undefined,
      kind,
    };
    setDraft((current) => ({ ...current, requestKey: id }));
    setSaving(true);
    if (sharedFromAndroid) setLastShareAttempt(new Date());
    setStatus(null);
    setError(null);
    setSavedCapture(null);
    rememberUndoTarget(null);
    try {
      const outcome = await submitCapture(record);
      const transition = interpretCaptureSubmission(outcome);
      if (transition.requestId !== id) {
        id = transition.requestId;
        record.requestId = id;
        setDraft((current) => ({ ...current, requestKey: id }));
      }
      if (transition.kind === "saved") {
        if (previousRejectedId && previousRejectedId !== id)
          await discardCaptureFromOutbox(previousRejectedId).catch(
            () => undefined,
          );
        acknowledge(record, transition.item);
        setStatus(
          kind === "Review" ? "Added to Review inbox." : "Saved to Library.",
        );
        if (shareDraftId)
          await removeShareDraft(shareDraftId).catch(() => undefined);
      } else {
        if (transition.durable) await handOffShare(id).catch(() => undefined);
        if (transition.kind === "queued") {
          if (sharedFromAndroid) setShareQueued(true);
          setStatus(
            sharedFromAndroid
              ? "Queued offline. Momentum will sync it when you reconnect."
              : transition.message,
          );
        } else if (transition.kind === "conflict") {
          setShareQueued(false);
          setStatus(
            "The server reports a request conflict. Retry sync after checking the draft.",
          );
        } else if (transition.kind === "rejected" && transition.durable) {
          setShareQueued(false);
          const rejected = {
            requestId: id,
            text,
            context: context || undefined,
            kind,
            createdAt: Date.now(),
            status: "rejected" as const,
            lastError: transition.message,
          };
          setRejectedDraft(rejected);
          setStatus("Capture was rejected. Edit the draft and save again.");
          setError(transition.message + " The draft is still on this device.");
        } else {
          const detail = transition.durable
            ? " The draft is still on this device."
            : " The draft could not be kept on this device.";
          setError(transition.message + detail);
        }
      }
      await refreshOutbox().catch(() => undefined);
    } catch (caught) {
      if (caught instanceof CaptureOutboxConflictError) {
        setDraft((current) => ({ ...current, requestKey: null }));
        setError(
          "This draft changed while a previous copy was queued. Save it again to create a new request.",
        );
      } else {
        setError(
          caught instanceof Error
            ? caught.message
            : "Capture could not be saved.",
        );
      }
    } finally {
      setSaving(false);
    }
  }

  async function undoSavedCapture() {
    if (!savedCapture) return;
    try {
      await archiveCapture(savedCapture.id, savedCapture.version);
    } catch (caught) {
      setError(
        caught instanceof CaptureArchiveConflictError
          ? "This capture changed elsewhere. Refresh Library before undoing."
          : "Could not undo this capture. Try again.",
      );
      return;
    }
    setSavedCapture(null);
    rememberUndoTarget(null);
    setStatus("Capture archived. Undo complete.");
  }

  const nextShareRetryAt =
    sharedFromAndroid &&
    shareQueued &&
    lastShareAttempt &&
    (typeof navigator === "undefined" || navigator.onLine)
      ? new Date(lastShareAttempt.getTime() + 30_000)
      : null;

  return (
    <section
      className={`standalone-capture${sharedFromAndroid ? " android-share" : ""}`}
      aria-labelledby="standalone-capture-title"
    >
      <div className="standalone-capture-card">
        <span className="eyebrow">
          {sharedFromAndroid ? "Shared to Momentum" : "Quick capture"}
        </span>
        <h1 id="standalone-capture-title">
          {taskMode ? "Add a task" : "Save something for later"}
        </h1>
        <p className="muted">
          {taskMode
            ? "Capture one actionable task. Add it to a quest or project after saving."
            : "Keep the exact text or link now. Organize it from Library when you are ready."}
        </p>
        {sharedFromAndroid && text.trim() && (
          <aside
            className="standalone-share-preview"
            aria-label="Shared content preview"
          >
            <span className="eyebrow">Shared content</span>
            {shareTitle && (
              <p>
                <strong>Title</strong>
                <br />
                {shareTitle}
              </p>
            )}
            {shareUrl && (
              <p>
                <strong>URL</strong>
                <br />
                <a href={shareUrl}>{shareUrl}</a>
              </p>
            )}
            {shareSelectedText && (
              <p>
                <strong>Selected text</strong>
                <br />
                {shareSelectedText}
              </p>
            )}
            {!shareTitle && !shareUrl && <p>{text.trim()}</p>}
            {shareUrl && withoutTracking(new URL(shareUrl)) !== shareUrl && (
              <button
                type="button"
                className="link-button"
                onClick={useCleanShareUrl}
              >
                Strip tracking parameters
              </button>
            )}
            {duplicateShare && (
              <div className="standalone-share-duplicate">
                <strong>Already saved</strong>
                <span>{duplicateShare.title}</span>
                <Link
                  href={`/library/${encodeURIComponent(duplicateShare.id)}`}
                >
                  Open existing
                </Link>
                <button
                  type="button"
                  className="link-button"
                  onClick={appendShareContext}
                >
                  Append new context
                </button>
              </div>
            )}
          </aside>
        )}
        <form className="capture-form" onSubmit={save}>
          <label htmlFor="standalone-capture-input">
            {taskMode ? "Task title" : "What did you find?"}
          </label>
          <textarea
            id="standalone-capture-input"
            ref={inputRef}
            value={text}
            readOnly={saving && !ordinary}
            onChange={(event) => {
              edited.current = true;
              const value = event.target.value;
              persistContent({ text: value, context, kind });
              setSelection([
                event.target.selectionStart,
                event.target.selectionEnd,
              ]);
            }}
            onSelect={({ currentTarget: { selectionStart, selectionEnd } }) => {
              setSelection([selectionStart, selectionEnd]);
              if (ordinary && requestKey)
                setStorageError(
                  !writeQuickCaptureDraft(
                    {
                      text,
                      context,
                      kind,
                      more: showContext,
                      selectionStart,
                      selectionEnd,
                      requestId: requestKey,
                    },
                    true,
                  ),
                );
            }}
            placeholder={
              taskMode
                ? "What needs to be done?"
                : "A thought, link, task, or something to remember…"
            }
            required
            aria-describedby={
              captureNearLimit ? "standalone-capture-limit" : undefined
            }
          />
          {captureNearLimit && (
            <p id="standalone-capture-limit" className="form-note">
              {textBytes.toLocaleString()} /{" "}
              {CAPTURE_TEXT_MAX_BYTES.toLocaleString()} bytes
              {showContext
                ? ` · context ${contextBytes.toLocaleString()} / ${CAPTURE_CONTEXT_MAX_BYTES.toLocaleString()} bytes`
                : ""}
            </p>
          )}
          <button
            type="button"
            className="optional-toggle"
            aria-expanded={showContext}
            onClick={() => rememberDetails(!showContext)}
          >
            {showContext ? "Hide Details" : "Details"}
          </button>
          {showContext && (
            <>
              {!taskMode && (
                <>
                  <label>
                    Save as
                    <select
                      disabled={saving && !ordinary}
                      value={kind ?? ""}
                      onChange={(event) => {
                        edited.current = true;
                        const nextKind =
                          event.target.value === "Review"
                            ? "Review"
                            : undefined;
                        persistContent({ text, context, kind: nextKind });
                      }}
                    >
                      <option value="">Note or link</option>
                      <option value="Review">Review</option>
                    </select>
                  </label>
                </>
              )}
              <label htmlFor="standalone-capture-context" className="muted">
                {taskMode ? "Notes (optional)" : "Why it matters"}
              </label>
              <input
                id="standalone-capture-context"
                readOnly={saving && !ordinary}
                value={context}
                onChange={(event) => {
                  edited.current = true;
                  const value = event.target.value;
                  persistContent({ text, context: value, kind });
                }}
                placeholder={
                  taskMode
                    ? "Add context or a definition of done…"
                    : "A note for future you…"
                }
                aria-describedby={
                  captureNearLimit ? "standalone-capture-limit" : undefined
                }
              />
            </>
          )}
          {ordinary &&
            showContext &&
            (text || context) &&
            !outbox.some((record) => record.requestId === requestKey) && (
              <button
                type="button"
                className="button button-ghost"
                onClick={() => {
                  edited.current = true;
                  if (requestKey)
                    setStorageError(!clearQuickCaptureDraft(requestKey));
                  setDraft({ ...emptyDraft });
                  setSelection([0, 0]);
                  setShowContext(false);
                }}
              >
                Discard draft
              </button>
            )}
          <div className="dialog-actions">
            <button
              className="button button-primary"
              type="submit"
              disabled={!text.trim() || saving}
            >
              {saving
                ? "Saving…"
                : outbox.some((record) => record.requestId === requestKey)
                  ? "Retry save"
                  : taskMode
                    ? "Save task"
                    : "Save to Library"}
            </button>
            {!taskMode && (
              <Link className="button button-ghost" href="/library">
                Open Library
              </Link>
            )}
            {offlineShell === "ready" && (
              // A document navigation lets the service worker serve this offline.
              <a className="button button-ghost" href="/offline">
                Offline work
              </a>
            )}
          </div>
          {storageError && (
            <p className="form-note" role="alert">
              This browser could not keep the draft on this device.
            </p>
          )}
          <div
            className={
              status ? "standalone-capture-status form-note" : "sr-only"
            }
          >
            <span role="status">{status}</span>
            {sharedFromAndroid && lastShareAttempt && (
              <small className="form-note">
                Last sync attempt: {lastShareAttempt.toLocaleTimeString()} ·
                {nextShareRetryAt
                  ? ` next retry at ${nextShareRetryAt.toLocaleTimeString()}.`
                  : " next retry when Momentum reconnects."}
              </small>
            )}
            {status && (
              <>
                {savedCapture && (
                  <>
                    <Link
                      className="button button-primary"
                      href={
                        savedCapture.kind === "Review"
                          ? `/movement/review?item=${encodeURIComponent(savedCapture.id)}`
                          : `/tasks?new=quest&sourceItemId=${encodeURIComponent(savedCapture.id)}`
                      }
                    >
                      {savedCapture.kind === "Review"
                        ? "Open Review"
                        : "Make task"}
                    </Link>
                    <button
                      type="button"
                      className="toast-undo"
                      onClick={() => void undoSavedCapture()}
                    >
                      Undo
                    </button>
                  </>
                )}
                {savedTask && (
                  <Link
                    className="button button-primary"
                    href={`/tasks/${encodeURIComponent(savedTask.id)}`}
                  >
                    Open task
                  </Link>
                )}
                {sharedFromAndroid && savedCapture && (
                  <Link className="button button-ghost" href="/">
                    Done
                  </Link>
                )}
                {taskConflict && (
                  <button
                    type="button"
                    className="button button-ghost"
                    onClick={() => void retryQueuedTask()}
                    disabled={saving}
                  >
                    Retry sync
                  </button>
                )}
                {conflict && (
                  <button
                    type="button"
                    className="button button-ghost"
                    onClick={() => void retryQueuedCapture()}
                    disabled={saving}
                  >
                    Retry sync
                  </button>
                )}
              </>
            )}
          </div>
          {error && (
            <p className="form-note" role="alert">
              {error} Your draft remains unchanged.
            </p>
          )}
          <p className="form-note">
            Private LAN workspace · no account required.
          </p>
        </form>
      </div>
    </section>
  );
}
