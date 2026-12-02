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

const currentKey = "momentum:quick-capture-draft:v2";
const legacyKey = "momentum:quick-capture-draft:v1";
const recordKey = (id: string) => currentKey + ":" + id;

const retiredLibraryDraftKeys = new Set([
  "context",
  "userComment",
  "originalUserComment",
  "reviewStage",
  "reviewPriority",
]);

function scrubDraftValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubDraftValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !retiredLibraryDraftKeys.has(key))
      .map(([key, nested]) => [key, scrubDraftValue(nested)]),
  );
}

/** Remove retired metadata from every dormant note draft, not only the open note. */
export function scrubLibraryDraftStorage() {
  try {
    const storage = window.sessionStorage;
    for (const key of Object.keys(storage)) {
      if (!key.startsWith("momentum:library-draft:")) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      try {
        storage.setItem(key, JSON.stringify(scrubDraftValue(JSON.parse(raw))));
      } catch {
        storage.removeItem(key);
      }
    }
  } catch {
    // Session storage can be unavailable in private browsing.
  }
}

export function readQuickCaptureDraft(): QuickCaptureDraft | null {
  try {
    const storage = window.localStorage;
    const id = storage.getItem(currentKey) ?? storage.getItem(legacyKey);
    if (!id) return null;
    const raw = storage.getItem(
      storage.getItem(currentKey) ? recordKey(id) : `${legacyKey}:${id}`,
    );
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
    const result: QuickCaptureDraft = {
      requestId: id,
      text: draft.text,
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
    // Migrate the old local draft without retaining the retired context key.
    if (!storage.getItem(currentKey)) {
      storage.setItem(recordKey(id), JSON.stringify(result));
      storage.setItem(currentKey, id);
    }
    for (const key of Object.keys(storage))
      if (key === legacyKey || key.startsWith(`${legacyKey}:`))
        storage.removeItem(key);
    return result;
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
