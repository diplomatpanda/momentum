import { captureSizeError } from "./capture-contract";
import type { CaptureKind, LibraryContentKind } from "./library-kinds";
import {
  discardRejectedCapture,
  listCaptureOutbox,
  queuedCaptureNotice,
  retryCaptureFromOutbox,
  submitCapture,
  type CaptureLibraryItem,
} from "./capture-outbox";
import type {
  QuickCaptureDraft,
  QuickCaptureType,
  RejectedQuickCapture,
} from "./quick-capture-draft";
import {
  discardRejectedTask,
  listTaskOutbox,
  retryTaskFromOutbox,
  submitTaskCapture,
} from "./task-outbox";
import {
  discardRejectedWorkspaceCapture,
  listWorkspaceCaptureOutbox,
  submitWorkspaceCapture,
} from "./workspace-capture-outbox";

export type QuickCaptureReceipt = {
  type: QuickCaptureType;
  id: string;
  libraryVersion?: number;
};

export type QueuedQuickCapture = RejectedQuickCapture & {
  text: string;
  context: string;
  message: string;
  status: "pending" | "rejected" | "conflict";
};

export function libraryCaptureReceipt(
  item: CaptureLibraryItem,
  kind?: CaptureKind,
): QuickCaptureReceipt {
  return {
    type: libraryQuickCaptureType(kind === "Scratch" ? kind : item.kind),
    id: item.id,
    libraryVersion: item.version,
  };
}

export function libraryQuickCaptureType(
  kind?: CaptureKind | LibraryContentKind,
) {
  if (kind === "Scratch") return "scratch";
  return kind === "Review" ? "review" : "note";
}

function libraryType(type: QuickCaptureType) {
  return type === "note" || type === "review" || type === "scratch";
}

function workspaceType(type: QuickCaptureType) {
  return type === "project" || type === "quest";
}

export function quickCapturePayload(
  draft: QuickCaptureDraft,
  type: QuickCaptureType,
) {
  const error = captureSizeError(draft.text, draft.context);
  if (error) throw new Error(error);
  if (draft.text.includes("\0") || draft.context.includes("\0"))
    throw new Error("Remove unsupported characters from this capture.");
  const [first, ...rest] = draft.text.trim().split(/\r\n?|\n/);
  const title = first.trim();
  const notes = [rest.join("\n").trim(), draft.context]
    .filter((value) => value.trim())
    .join("\n\n");
  if (!libraryType(type)) {
    if (workspaceType(type) && title.length > 200)
      throw new Error("Use a title of 200 characters or fewer.");
    const notesError = captureSizeError(title, notes);
    if (notesError) throw new Error(notesError);
  }
  return { title, notes };
}

export async function listQueuedQuickCaptures(): Promise<QueuedQuickCapture[]> {
  const [library, tasks, workspace] = await Promise.allSettled([
    listCaptureOutbox(),
    listTaskOutbox(),
    listWorkspaceCaptureOutbox(),
  ]);
  const records: QueuedQuickCapture[] = [];
  if (library.status === "fulfilled") {
    for (const item of library.value) {
      records.push({
        type: libraryQuickCaptureType(item.kind),
        requestId: item.requestId,
        text: item.text,
        context: item.context ?? "",
        status: item.status,
        message:
          item.status === "pending"
            ? queuedCaptureNotice
            : (item.lastError ?? "Could not sync this capture."),
      });
    }
  }
  if (tasks.status === "fulfilled") {
    for (const item of tasks.value) {
      records.push({
        type: "task",
        requestId: item.requestId,
        text: item.title,
        context: item.notes ?? "",
        status: item.status,
        message:
          item.status === "pending"
            ? queuedCaptureNotice
            : (item.lastError ?? "Could not sync this task."),
      });
    }
  }
  if (workspace.status === "fulfilled") {
    for (const item of workspace.value) {
      records.push({
        type: item.type,
        requestId: item.requestId,
        text: item.title,
        context: item.notes ?? "",
        status: item.status,
        message:
          item.status === "pending"
            ? queuedCaptureNotice
            : (item.lastError ?? "Could not sync this capture."),
      });
    }
  }
  return records;
}

export async function resetQuickCaptureConflict(item: QueuedQuickCapture) {
  if (item.status !== "conflict") return;
  if (libraryType(item.type)) await retryCaptureFromOutbox(item.requestId);
  if (item.type === "task") await retryTaskFromOutbox(item.requestId);
}

export async function saveQuickCapture(
  draft: QuickCaptureDraft,
  type: QuickCaptureType,
  { title, notes }: ReturnType<typeof quickCapturePayload>,
) {
  const rejected = draft.rejected;
  let receipt: QuickCaptureReceipt | undefined;
  const identity = { requestId: draft.requestId };
  let result;
  if (libraryType(type)) {
    const kind =
      type === "review" ? "Review" : type === "scratch" ? "Scratch" : undefined;
    result = await submitCapture({
      ...identity,
      text: draft.text,
      context: draft.context || undefined,
      kind,
      originRequestId:
        rejected && libraryType(rejected.type) ? rejected.requestId : undefined,
      quickCapture: true,
    });
    if (result.status === "saved")
      receipt = libraryCaptureReceipt(result.item, kind);
  } else if (type === "task") {
    result = await submitTaskCapture({
      ...identity,
      title,
      notes,
      originRequestId:
        rejected?.type === "task" ? rejected.requestId : undefined,
      quickCapture: true,
    });
    if (result.status === "saved") receipt = { type, id: result.task.id };
  } else {
    result = await submitWorkspaceCapture({
      ...identity,
      type,
      title,
      notes,
      originRequestId:
        rejected && workspaceType(rejected.type)
          ? rejected.requestId
          : undefined,
    });
    if (result.status === "saved") receipt = { type, id: result.entity.id };
  }
  if (
    rejected &&
    (result.status === "saved" ||
      (result.status === "deferred" && result.durable))
  ) {
    const discard = libraryType(rejected.type)
      ? discardRejectedCapture
      : rejected.type === "task"
        ? discardRejectedTask
        : discardRejectedWorkspaceCapture;
    await discard(rejected.requestId).catch(() => undefined);
  }
  return { result, receipt };
}
