import { queuedCaptureNotice } from "./capture-outbox";
import type {
  CaptureLibraryItem,
  CaptureOutboxRecord,
  CaptureOutboxSyncResult,
  CaptureSubmitResult,
} from "./capture-outbox";

export type CaptureTransition =
  | {
      kind: "saved";
      requestId: string;
      durable: boolean;
      item: CaptureLibraryItem;
    }
  | {
      kind: "queued" | "conflict" | "rejected" | "failed";
      requestId: string;
      durable: boolean;
      message: string;
    };

/** Keep foreground and reconnect handling on the same state vocabulary. */
export function interpretCaptureSubmission(
  result: CaptureSubmitResult,
): CaptureTransition {
  if (result.status === "saved")
    return {
      kind: "saved",
      requestId: result.requestId,
      durable: result.durable,
      item: result.item,
    };
  if (result.status === "deferred")
    return {
      kind: result.durable ? "queued" : "failed",
      requestId: result.requestId,
      durable: result.durable,
      message: result.durable ? queuedCaptureNotice : result.message,
    };
  if (result.status === "conflict")
    return {
      kind: result.durable ? "conflict" : "failed",
      requestId: result.requestId,
      durable: result.durable,
      message: result.message,
    };
  return {
    kind: "rejected",
    requestId: result.requestId,
    durable: result.durable,
    message: result.message,
  };
}

/** Find the matching receipt without depending on a second IndexedDB read. */
export function captureAcknowledgement(
  result: CaptureOutboxSyncResult,
  ...ids: (string | null | undefined)[]
) {
  return result.acknowledged.find(({ record }) =>
    ids.includes(record.requestId),
  );
}

export function captureSyncDisposition(
  result: CaptureOutboxSyncResult,
  id: string,
  records: CaptureOutboxRecord[] = [],
) {
  if (
    result.conflicts &&
    records.some(
      (record) => record.requestId === id && record.status === "conflict",
    )
  )
    return "conflict";
  if (result.rejected.includes(id)) return "rejected";
  if (result.deferred.includes(id)) return "queued";
  return null;
}
