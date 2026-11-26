"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { readShareDraft, removeShareDraft } from "../lib/share-draft";
import {
  CaptureDeliveryError,
  CaptureOutboxConflictError,
  CaptureOutboxRejectedError,
  createCaptureRequestId,
  type CaptureOutboxRecord,
  listCaptureOutbox,
  retryCaptureFromOutbox,
  saveCaptureToLibrary,
  syncCaptureOutbox,
} from "../lib/capture-outbox";

function isShareDraftId(value: string | null): value is string {
  return Boolean(
    value &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    ),
  );
}

export function StandaloneCapture({
  sharedFromAndroid = false,
}: {
  sharedFromAndroid?: boolean;
}) {
  const [text, setText] = useState("");
  const [shareDraftId, setShareDraftId] = useState<string>();
  const [context, setContext] = useState("");
  const [showContext, setShowContext] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [requestKey, setRequestKey] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<CaptureOutboxRecord[]>([]);
  const [savedCapture, setSavedCapture] = useState<{
    id: string;
    version: number;
  } | null>(null);
  const userEdited = useRef(false);

  const refreshOutbox = useCallback(async () => {
    const records = await listCaptureOutbox();
    setOutbox(records);
    return records;
  }, []);

  useEffect(() => {
    let cancelled = false;
    const queryId = new URLSearchParams(window.location.search).get("draft");
    const shareId =
      sharedFromAndroid && isShareDraftId(queryId) ? queryId : undefined;
    void Promise.all([
      listCaptureOutbox().catch(() => []),
      shareId ? readShareDraft(shareId).catch(() => undefined) : undefined,
    ]).then(([records, draft]) => {
      if (cancelled) return;
      setOutbox(records);
      if (userEdited.current) return;
      const record = sharedFromAndroid
        ? shareId &&
          records.find(
            (item) =>
              item.requestId === shareId || item.originRequestId === shareId,
          )
        : records[0];
      if (shareId && (draft || record)) setShareDraftId(shareId);
      if (record) {
        setText(record.text);
        setContext(record.context ?? "");
        setRequestKey(record.requestId);
        if (record.status === "rejected") {
          setError(
            record.lastError ?? "Edit this capture before trying again.",
          );
        } else {
          setStatus(
            record.status === "conflict"
              ? "This capture needs a manual retry."
              : "A queued draft is ready to retry.",
          );
        }
      } else if (draft && shareId) {
        const values = [
          draft.text,
          draft.url && !draft.text?.includes(draft.url) ? draft.url : undefined,
        ].filter(Boolean);
        setText(values.join("\n") || draft.title || "");
        setRequestKey(shareId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [sharedFromAndroid]);

  useEffect(() => {
    const drain = () => {
      void syncCaptureOutbox().then((result) => {
        if (result.sent > 0) {
          setStatus("Saved queued captures to Library.");
        }
        if (result.conflicts > 0) {
          setStatus("A queued capture needs a manual retry.");
        }
        void refreshOutbox()
          .then((records) => {
            const rejected = records.find(
              (record) => record.status === "rejected",
            );
            if (rejected) {
              setStatus(
                rejected.lastError
                  ? `This capture needs correction: ${rejected.lastError}`
                  : "This capture needs correction before it can be retried.",
              );
              setError(rejected.lastError ?? null);
            }
          })
          .catch(() => undefined);
      });
    };
    window.addEventListener("online", drain);
    return () => window.removeEventListener("online", drain);
  }, [refreshOutbox]);

  const conflict = outbox.find((record) => record.status === "conflict");

  async function retryQueuedCapture() {
    if (!conflict) return;
    await retryCaptureFromOutbox(conflict.requestId);
    setStatus("Retrying queued capture…");
    await syncCaptureOutbox();
    const records = await refreshOutbox();
    const current = records.find(
      (record) => record.requestId === conflict.requestId,
    );
    if (current?.status === "conflict") {
      setStatus("The server still reports a conflict. The draft is unchanged.");
    } else if (!current) {
      setStatus("Queued capture saved to Library.");
      setRequestKey(null);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || saving) return;
    const id = requestKey ?? createCaptureRequestId();
    setRequestKey(id);
    setSaving(true);
    setStatus(null);
    setError(null);
    setSavedCapture(null);
    try {
      const delivery = await saveCaptureToLibrary({
        requestId: id,
        originRequestId: shareDraftId,
        text,
        context: context || undefined,
      });
      setSavedCapture({
        id: delivery.item.id,
        version: delivery.item.version,
      });
      if (shareDraftId)
        await removeShareDraft(shareDraftId).catch(() => undefined);
      setShareDraftId(undefined);
      setStatus("Saved to Library.");
      setRequestKey(null);
      setText("");
      setContext("");
      await refreshOutbox().catch(() => undefined);
    } catch (caught) {
      if (caught instanceof CaptureDeliveryError) {
        if (caught.requestId) setRequestKey(caught.requestId);
        if (caught.kind === "conflict") {
          setStatus(
            "The server reports a request conflict. Retry sync after checking the draft.",
          );
        } else if (
          caught.queued &&
          (caught.kind === "network" || caught.kind === "temporary")
        ) {
          if (shareDraftId)
            await removeShareDraft(shareDraftId).catch(() => undefined);
          setStatus("Queued on this device. Will save when connected.");
          await refreshOutbox().catch(() => undefined);
        } else {
          setError(caught.message);
        }
        await refreshOutbox().catch(() => undefined);
      } else if (caught instanceof CaptureOutboxRejectedError) {
        if (caught.requestId) setRequestKey(caught.requestId);
        setError(caught.message);
        setStatus("This capture needs correction before it can be retried.");
        await refreshOutbox().catch(() => undefined);
      } else if (caught instanceof CaptureOutboxConflictError) {
        setRequestKey(null);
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
              userEdited.current = true;
              setText(event.target.value);
            }}
            placeholder="A thought, link, task, or something to remember…"
            required
          />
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
                  userEdited.current = true;
                  setContext(event.target.value);
                }}
                placeholder="A note for future you…"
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
                : requestKey
                  ? "Retry save"
                  : "Save to Library"}
            </button>
            <Link className="button button-ghost" href="/library">
              Open Library
            </Link>
          </div>
          {status && (
            <p className="form-note" role="status">
              {status}
              {savedCapture && (
                <button
                  type="button"
                  className="toast-undo"
                  onClick={() => void undoSavedCapture()}
                >
                  Undo
                </button>
              )}
              {conflict && (
                <button
                  type="button"
                  className="button button-ghost"
                  onClick={() => void retryQueuedCapture()}
                >
                  Retry sync
                </button>
              )}
            </p>
          )}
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
