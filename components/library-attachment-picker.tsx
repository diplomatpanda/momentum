"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Paperclip } from "lucide-react";
import {
  createAttachmentUploadRecord,
  enqueueAttachmentUpload,
  listAttachmentUploads,
  syncAttachmentUploads,
  notifyAttachmentUploadEnqueued,
  type AttachmentUploadRecord,
} from "../lib/attachment-outbox";

const nextAttachmentPositionByItem = new Map<string, number>();

export function LibraryAttachmentPicker({
  itemId,
  nextPosition = 0,
  disabled = false,
  compact = false,
  toolbar = false,
}: {
  itemId: string;
  nextPosition?: number;
  disabled?: boolean;
  /** Compact mode is used by the offline capture form. */
  compact?: boolean;
  /** Render the picker as an editor toolbar control without refreshing the route. */
  toolbar?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const nextPositionRef = useRef(
    Math.max(nextPositionByItem(itemId), nextPosition),
  );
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
    nextPositionRef.current = Math.max(nextPositionRef.current, nextPosition);
    nextAttachmentPositionByItem.set(itemId, nextPositionRef.current);
  }, [itemId, nextPosition]);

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
      const ownRequestIds = new Set(
        (await listAttachmentUploads())
          .filter((record) => record.itemId === itemId)
          .map((record) => record.requestId),
      );
      const results = (await syncAttachmentUploads()).filter((result) =>
        ownRequestIds.has(result.requestId),
      );
      const saved = results.filter(
        (result) => result.status === "saved",
      ).length;
      const deferred = results.filter(
        (result) => result.status !== "saved",
      ).length;
      if (deferred) {
        setMessage(
          `${deferred} attachment${deferred === 1 ? "" : "s"} still queued. Retry uploads to try again.`,
        );
      } else if (saved) {
        setMessage(
          `${saved} attachment${saved === 1 ? "" : "s"} saved to Library.`,
        );
      }
      if (saved && !toolbar) router.refresh();
      if (!toolbar) notifyAttachmentUploadEnqueued();
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Upload failed.");
    } finally {
      setBusy(false);
    }
  }

  async function choose(files: FileList | null) {
    if (!files?.length) return;
    setMessage(null);
    setBusy(true);
    try {
      let position = Math.max(
        nextPositionRef.current,
        ...(await listAttachmentUploads())
          .filter((record) => record.itemId === itemId)
          .map((record) => record.position + 1),
      );
      for (const file of Array.from(files)) {
        const record = await createAttachmentUploadRecord({
          itemId,
          file,
          position,
        });
        await enqueueAttachmentUpload(record);
        position += 1;
        nextPositionRef.current = position;
        nextAttachmentPositionByItem.set(itemId, position);
      }
      await refresh();
      setMessage(
        navigator.onLine
          ? "Attachment queued. Uploading securely…"
          : "Attachment queued on this device. Reconnect to upload.",
      );
      if (navigator.onLine) await sync(true);
      else notifyAttachmentUploadEnqueued();
    } catch (error) {
      notifyAttachmentUploadEnqueued();
      await refresh();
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

  const pickerClass = [
    "attachment-picker",
    compact ? "attachment-picker-compact" : "",
    toolbar ? "attachment-picker-toolbar" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section className={pickerClass} aria-label="Add Library attachments">
      <div className="attachment-picker-row">
        <button
          type="button"
          className="secondary-button attachment-picker-button"
          onClick={() => input.current?.click()}
          disabled={disabled || busy}
        >
          <Paperclip size={16} aria-hidden="true" />
          Add attachment
        </button>
        <input
          ref={input}
          type="file"
          multiple
          accept="image/*,video/*,application/pdf"
          aria-label="Add attachment files"
          disabled={disabled || busy}
          onChange={(event) => void choose(event.target.files)}
          hidden
        />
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
      {!toolbar && (
        <p className="form-note">
          Images are packed locally when safe; original files stay on this
          device until Library confirms the upload.
        </p>
      )}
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

function nextPositionByItem(itemId: string) {
  return nextAttachmentPositionByItem.get(itemId) ?? 0;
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
