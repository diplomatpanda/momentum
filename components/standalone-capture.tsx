"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { readShareDraft, removeShareDraft } from "../lib/share-draft";
import {
  CaptureOutboxConflictError,
  createCaptureRequestId,
  discardCaptureFromOutbox,
  type CaptureOutboxRecord,
  listCaptureOutbox,
  queuedCaptureNotice,
  retryCaptureFromOutbox,
  submitCapture,
} from "../lib/capture-outbox";
import { useCamp } from "./camp";
import { useOfflineShellReady } from "./use-offline-shell-ready";
import type { CaptureKind } from "../lib/library-kinds";
import {
  utf8ByteLength,
  CAPTURE_CONTEXT_MAX_BYTES,
  CAPTURE_TEXT_MAX_BYTES,
} from "../lib/capture-contract";

const emptyDraft = {
  text: "",
  context: "",
  requestKey: null as string | null,
  kind: undefined as CaptureKind | undefined,
};
const undoStorageKey = "momentum:standalone-capture-undo";

type CaptureUndoTarget = { id: string; version: number; kind?: CaptureKind };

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
}: {
  sharedFromAndroid?: boolean;
  initialReview?: boolean;
}) {
  const [draft, setDraft] = useState({
    ...emptyDraft,
    kind: initialReview ? "Review" : undefined,
  } as typeof emptyDraft);
  const { text, context, requestKey, kind } = draft;
  const edited = useRef(false);
  const replayedRequest = useRef<string | null>(null);
  const [shareDraftId, setShareDraftId] = useState<string>();
  const [showContext, setShowContext] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<CaptureOutboxRecord[]>([]);
  const [savedCapture, setSavedCapture] = useState<CaptureUndoTarget | null>(
    null,
  );
  const [rejectedDraft, setRejectedDraft] =
    useState<CaptureOutboxRecord | null>(null);
  const { captureSyncResult, syncQueuedCaptures } = useCamp();
  const offlineShell = useOfflineShellReady();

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
      shareId ? readShareDraft(shareId).catch(() => undefined) : undefined,
    ]).then(([records, sharedDraft]) => {
      if (!active) return;
      setOutbox(records);
      if (edited.current) return;
      const candidates = sharedFromAndroid
        ? records.filter(
            (record) =>
              record.requestId === shareId ||
              record.originRequestId === shareId,
          )
        : initialReview
          ? records.filter((record) => record.kind === "Review")
          : records;
      const queued =
        candidates.find(
          (record) =>
            record.status === "pending" || record.status === "conflict",
        ) ?? candidates[0];
      if (queued) {
        if (shareId) setShareDraftId(shareId);
        setDraft({
          text: queued.text,
          context: queued.context ?? "",
          requestKey: queued.status === "rejected" ? null : queued.requestId,
          kind: queued.kind,
        });
        setShowContext(Boolean(queued.context));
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
      } else if (!sharedFromAndroid) {
        const previousCapture = readUndoTarget();
        if (previousCapture) {
          setSavedCapture(previousCapture);
          setStatus(
            previousCapture.kind === "Review"
              ? "Added to Review inbox."
              : "Saved to Library.",
          );
        }
      } else if (shareId && sharedDraft) {
        const { text, url, title } = sharedDraft;
        const values = [
          text,
          url && !text?.includes(url) ? url : undefined,
        ].filter(Boolean);
        setShareDraftId(shareId);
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
  }, [initialReview, sharedFromAndroid]);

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
      setDraft((current) => {
        if (current.requestKey !== record.requestId) return current;
        return current.text === record.text &&
          (current.context || undefined) === record.context &&
          current.kind === record.kind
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
    },
    [],
  );

  useEffect(() => {
    if (!captureSyncResult) return;
    let active = true;
    const activeId =
      requestKey ??
      (sharedFromAndroid
        ? new URLSearchParams(window.location.search).get("draft")
        : null);
    const acknowledgement = captureSyncResult.acknowledged.find(
      ({ record }) => record.requestId === activeId,
    );
    void listCaptureOutbox()
      .then((records) => {
        if (!active) return;
        setOutbox(records);
        if (
          !acknowledgement &&
          captureSyncResult.conflicts &&
          records.some(
            (record) =>
              record.requestId === requestKey && record.status === "conflict",
          )
        ) {
          setStatus("A queued capture needs a manual retry.");
        } else if (
          requestKey &&
          captureSyncResult.rejected.includes(requestKey)
        ) {
          const rejected = records.find(
            (record) => record.requestId === requestKey,
          );
          if (rejected) {
            setRejectedDraft(rejected);
            setStatus("Capture was rejected. Edit the draft and save again.");
          }
        } else if (
          requestKey &&
          captureSyncResult.deferred.includes(requestKey)
        ) {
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

  async function handOffShare(id: string) {
    if (!shareDraftId) return;
    // Keep the original opaque handoff URL when a rejected draft is replaced.
    // The replacement carries originRequestId so that URL can still reload it.
    if (shareDraftId !== id) return;
    await removeShareDraft(shareDraftId).catch(() => undefined);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || saving) return;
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
    const record = {
      requestId: id,
      originRequestId: previousRejectedId ?? shareDraftId,
      text,
      context: context || undefined,
      kind,
    };
    setDraft((current) => ({ ...current, requestKey: id }));
    setSaving(true);
    setStatus(null);
    setError(null);
    setSavedCapture(null);
    rememberUndoTarget(null);
    try {
      const outcome = await submitCapture(record);
      if (outcome.requestId && outcome.requestId !== id) {
        id = outcome.requestId;
        record.requestId = id;
        setDraft((current) => ({ ...current, requestKey: id }));
      }
      if (outcome.status === "saved") {
        if (previousRejectedId && previousRejectedId !== id)
          await discardCaptureFromOutbox(previousRejectedId).catch(
            () => undefined,
          );
        acknowledge(record, outcome.item);
        setStatus(
          kind === "Review" ? "Added to Review inbox." : "Saved to Library.",
        );
        if (shareDraftId)
          await removeShareDraft(shareDraftId).catch(() => undefined);
      } else {
        if (outcome.durable) await handOffShare(id).catch(() => undefined);
        if (outcome.status === "deferred" && outcome.durable) {
          setStatus(queuedCaptureNotice);
        } else if (outcome.status === "conflict" && outcome.durable) {
          setStatus(
            "The server reports a request conflict. Retry sync after checking the draft.",
          );
        } else if (outcome.status === "rejected" && outcome.durable) {
          const rejected = {
            requestId: id,
            text,
            context: context || undefined,
            kind,
            createdAt: Date.now(),
            status: "rejected" as const,
            lastError: outcome.message,
          };
          setRejectedDraft(rejected);
          setStatus("Capture was rejected. Edit the draft and save again.");
          setError(outcome.message + " The draft is still on this device.");
        } else {
          const detail = outcome.durable
            ? " The draft is still on this device."
            : " The draft could not be kept on this device.";
          setError(outcome.message + detail);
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
      const response = await fetch(
        `/api/library/${encodeURIComponent(savedCapture.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            version: savedCapture.version,
            status: "archived",
          }),
        },
      );
      if (!response.ok && response.status !== 409) {
        setError("Could not undo this capture. Try again.");
        return;
      }
      if (response.status === 409) {
        const payload = (await response.json().catch(() => ({}))) as {
          item?: { status?: string };
        };
        if (payload.item?.status !== "archived") {
          setError(
            "This capture changed elsewhere. Refresh Library before undoing.",
          );
          return;
        }
      }
    } catch {
      setError("Could not undo this capture. Try again.");
      return;
    }
    setSavedCapture(null);
    rememberUndoTarget(null);
    setStatus("Capture archived. Undo complete.");
  }

  return (
    <section
      className="standalone-capture"
      aria-labelledby="standalone-capture-title"
    >
      <div className="standalone-capture-card">
        <span className="eyebrow">
          {sharedFromAndroid ? "Shared to Momentum" : "Quick capture"}
        </span>
        <h1 id="standalone-capture-title">Save something for later</h1>
        <p className="muted">
          Keep the exact text or link now. Organize it from Library when you are
          ready.
        </p>
        <form className="capture-form" onSubmit={save}>
          <label htmlFor="standalone-capture-input">What did you find?</label>
          <textarea
            id="standalone-capture-input"
            value={text}
            onChange={(event) => {
              edited.current = true;
              const value = event.target.value;
              setDraft((current) => ({ ...current, text: value }));
            }}
            placeholder="A thought, link, task, or something to remember…"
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
          <label>
            Save as
            <select
              value={kind ?? ""}
              onChange={(event) => {
                edited.current = true;
                const selection =
                  event.target.value === "Review" ? "Review" : undefined;
                setDraft((current) => ({
                  ...current,
                  kind: selection,
                  requestKey: null,
                }));
              }}
            >
              <option value="">Note or link</option>
              <option value="Review">Review</option>
            </select>
          </label>
          <button
            type="button"
            className="optional-toggle"
            aria-expanded={showContext}
            onClick={() => setShowContext((value) => !value)}
          >
            {showContext ? "Hide optional details" : "Add context (optional)"}
          </button>
          {showContext && (
            <>
              <label htmlFor="standalone-capture-context" className="muted">
                Why it matters
              </label>
              <input
                id="standalone-capture-context"
                value={context}
                onChange={(event) => {
                  edited.current = true;
                  const value = event.target.value;
                  setDraft((current) => ({ ...current, context: value }));
                }}
                placeholder="A note for future you…"
                aria-describedby={
                  captureNearLimit ? "standalone-capture-limit" : undefined
                }
              />
            </>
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
                  : "Save to Library"}
            </button>
            <Link className="button button-ghost" href="/library">
              Open Library
            </Link>
            {offlineShell === "ready" && (
              // A document navigation lets the service worker serve this offline.
              <a className="button button-ghost" href="/offline">
                Offline work
              </a>
            )}
          </div>
          <div className={status ? "form-note" : "sr-only"}>
            <span role="status">{status}</span>
            {status && (
              <>
                {savedCapture && (
                  <>
                    <Link
                      className="button button-primary"
                      href={
                        savedCapture.kind === "Review"
                          ? `/movement/review?item=${encodeURIComponent(savedCapture.id)}`
                          : `/quests?new=quest&sourceItemId=${encodeURIComponent(savedCapture.id)}`
                      }
                    >
                      {savedCapture.kind === "Review"
                        ? "Open Review"
                        : "Make quest"}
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
