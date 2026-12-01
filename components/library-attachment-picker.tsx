"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  createAttachmentUploadRecord,
  enqueueAttachmentUpload,
  listAttachmentUploads,
  syncAttachmentUploads,
  notifyAttachmentUploadEnqueued,
  type AttachmentUploadRecord,
} from "../lib/attachment-outbox";

export function LibraryAttachmentPicker({
  itemId,
  nextPosition = 0,
  disabled = false,
  compact = false,
}: {
  itemId: string;
  nextPosition?: number;
  disabled?: boolean;
  /** Compact mode is used by the offline capture form. */
  compact?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const [queued, setQueued] = useState<AttachmentUploadRecord[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      setQueued(
        (await listAttachmentUploads()).filter(
          (record) => record.itemId === itemId,
        ),
      );
    } catch {
      // A browser without IndexedDB still gets the regular picker error below.
    }
  }

  useEffect(() => {
    const initialLoad = window.setTimeout(() => void refresh(), 0);
    const onOnline = () => void sync();
    window.addEventListener("online", onOnline);
    return () => {
      window.clearTimeout(initialLoad);
      window.removeEventListener("online", onOnline);
    };
    // The picker is intentionally scoped to one Library item.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);

  async function sync(force = false) {
    if (
      (!force && busy) ||
      (typeof navigator !== "undefined" && !navigator.onLine)
    )
      return;
    setBusy(true);
    try {
      const results = await syncAttachmentUploads();
      const saved = results.filter(
        (result) => result.status === "saved",
      ).length;
      const deferred = results.filter(
        (result) => result.status !== "saved",
      ).length;
      if (saved) {
        setMessage(
          `${saved} attachment${saved === 1 ? "" : "s"} saved to Library.`,
        );
        router.refresh();
      } else if (deferred) {
        setMessage(
          "Attachment queued on this device. It will retry when connected.",
        );
      }
      notifyAttachmentUploadEnqueued();
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function choose(files: FileList | null) {
    if (!files?.length) return;
    setMessage(null);
    setBusy(true);
    try {
      let position = nextPosition;
      for (const file of Array.from(files)) {
        const record = await createAttachmentUploadRecord({
          itemId,
          file,
          position,
        });
        await enqueueAttachmentUpload(record);
        position += 1;
      }
      notifyAttachmentUploadEnqueued();
      await refresh();
      setMessage(
        navigator.onLine
          ? "Attachment queued. Uploading securely…"
          : "Attachment queued on this device. Reconnect to upload.",
      );
      if (navigator.onLine) await sync(true);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Attachment could not be queued.",
      );
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <section
      className={`attachment-picker${compact ? " attachment-picker-compact" : ""}`}
      aria-label="Add Library attachments"
    >
      <div className="attachment-picker-row">
        <label className="secondary-button attachment-picker-button">
          Add attachment
          <input
            ref={input}
            type="file"
            multiple
            accept="image/*,video/*,application/pdf"
            disabled={disabled || busy}
            onChange={(event) => void choose(event.target.files)}
          />
        </label>
        {queued.length > 0 && (
          <button
            type="button"
            className="secondary-button"
            onClick={() => void sync()}
            disabled={disabled || busy}
          >
            {busy ? "Uploading…" : "Retry uploads"}
          </button>
        )}
      </div>
      <p className="form-note">
        Images are packed locally when safe; original files stay on this device
        until Library confirms the upload.
      </p>
      {queued.length > 0 && (
        <ul className="attachment-picker-queue" aria-label="Queued attachments">
          {queued.map((record) => (
            <li key={record.requestId}>
              <span>{record.originalName || record.originalReference}</span>
              <span>
                {record.status === "failed"
                  ? (record.lastError ?? "Retry needed")
                  : record.status}
              </span>
            </li>
          ))}
        </ul>
      )}
      {message && (
        <p className="form-note" role="status">
          {message}
        </p>
      )}
    </section>
  );
}

/**
 * A form-friendly wrapper for offline capture surfaces. It deliberately has
 * no server dependency: selecting a file only writes the durable outbox.
 */
export function OfflineAttachmentPicker(props: {
  itemId: string;
  nextPosition?: number;
  disabled?: boolean;
}) {
  return <LibraryAttachmentPicker {...props} compact />;
}
