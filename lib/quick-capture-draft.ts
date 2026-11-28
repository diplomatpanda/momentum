import type { CaptureKind } from "./library-kinds";

export const quickCaptureTypes = [
  "task",
  "note",
  "review",
  "project",
  "quest",
  "scratch",
] as const;
export type QuickCaptureType = (typeof quickCaptureTypes)[number];
export type RejectedQuickCapture = {
  type: QuickCaptureType;
  requestId: string;
  linked?: boolean;
};

export type QuickCaptureDraft = {
  text: string;
  context: string;
  kind?: CaptureKind;
  more: boolean;
  selectionStart: number;
  selectionEnd: number;
  requestId: string;
  selectedType?: QuickCaptureType;
  projectId?: string;
  projectName?: string;
  addToThisWeek?: boolean;
  submissionType?: QuickCaptureType;
  rejected?: RejectedQuickCapture;
};

const currentKey = "momentum:quick-capture-draft:v1";
const recordKey = (id: string) => currentKey + ":" + id;

export function readQuickCaptureDraft(): QuickCaptureDraft | null {
  try {
    const id = window.localStorage.getItem(currentKey);
    if (!id) return null;
    const raw = window.localStorage.getItem(recordKey(id));
    if (!raw) return null;
    const draft = JSON.parse(raw) as Partial<QuickCaptureDraft> | null;
    if (!draft || draft.requestId !== id || typeof draft.text !== "string")
      return null;
    const position = (value: unknown) =>
      typeof value === "number" && Number.isSafeInteger(value)
        ? Math.min(draft.text!.length, Math.max(0, value))
        : 0;
    const selectedType = quickCaptureTypes.includes(
      draft.selectedType as QuickCaptureType,
    )
      ? draft.selectedType
      : quickCaptureTypes.includes(draft.submissionType as QuickCaptureType)
        ? draft.submissionType
        : draft.kind === "Review"
          ? "review"
          : draft.kind === "Scratch"
            ? "scratch"
            : undefined;
    return {
      requestId: id,
      text: draft.text,
      context: typeof draft.context === "string" ? draft.context : "",
      kind: draft.kind === "Review" ? "Review" : undefined,
      more: draft.more === true,
      selectionStart: position(draft.selectionStart),
      selectionEnd: position(draft.selectionEnd),
      selectedType,
      projectId:
        typeof draft.projectId === "string" && draft.projectId
          ? draft.projectId
          : undefined,
      projectName:
        typeof draft.projectName === "string" && draft.projectName
          ? draft.projectName
          : undefined,
      ...(draft.addToThisWeek === true ? { addToThisWeek: true } : {}),
      submissionType: quickCaptureTypes.includes(
        draft.submissionType as QuickCaptureType,
      )
        ? draft.submissionType
        : undefined,
      rejected:
        draft.rejected &&
        quickCaptureTypes.includes(draft.rejected.type) &&
        typeof draft.rejected.requestId === "string"
          ? {
              type: draft.rejected.type,
              requestId: draft.rejected.requestId,
              linked: draft.rejected.linked === true,
            }
          : undefined,
    };
  } catch {
    return null;
  }
}

export function writeQuickCaptureDraft(
  draft: QuickCaptureDraft,
  selectionOnly = false,
  expectedRequestId?: string,
): boolean {
  try {
    const storage = window.localStorage;
    const previous = storage.getItem(currentKey);
    if (expectedRequestId && previous !== expectedRequestId) return false;
    const key = recordKey(draft.requestId);
    if (
      selectionOnly &&
      (previous !== draft.requestId || !storage.getItem(key))
    )
      return true;
    storage.setItem(key, JSON.stringify(draft));
    if (!selectionOnly && previous !== draft.requestId) {
      storage.setItem(currentKey, draft.requestId);
      if (previous) storage.removeItem(recordKey(previous));
    }
    return true;
  } catch {
    return false;
  }
}

// Delete the submitted version by ID. A different tab may have advanced
// the pointer between the POST and its acknowledgement.
export function clearQuickCaptureDraft(expectedRequestId: string): boolean {
  try {
    window.localStorage.removeItem(recordKey(expectedRequestId));
    return true;
  } catch {
    return false;
  }
}
