"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { Dialog, requestId } from "./camp";
import { readOfflineRestoreGeneration } from "../lib/offline-restore-generation";

export function field(values: FormData, name: string) {
  return String(values.get(name) ?? "");
}

export async function workspaceWrite(
  path: string,
  method: "POST" | "PATCH" | "DELETE",
  data: object,
) {
  const restoreGeneration = await readOfflineRestoreGeneration({
    refreshServer: true,
  }).catch(() => undefined);
  const response = await fetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(restoreGeneration
        ? { "X-Momentum-Restore-Generation": restoreGeneration }
        : {}),
    },
    body: JSON.stringify(data),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    throw new WorkspaceWriteError(
      typeof body?.error === "string"
        ? body.error
        : "Could not save the change. Try again.",
      response.status,
      body,
    );
  }
  return body;
}

export class WorkspaceWriteError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
  }
}

export function useWorkspaceWrite() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  async function save(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      const stale =
        failure instanceof WorkspaceWriteError && failure.status === 409;
      if (stale) router.refresh();
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not save the change. Try again.",
      );
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return { save, error, pending };
}

export type WorkspaceFormReceipt = {
  message: string;
  href?: string;
  linkLabel?: string;
};

const repeatSelections = [
  "type",
  "parent",
  "projectId",
  "areaId",
  "parentProjectId",
  "questGroupId",
  "notes",
];
const repeatFieldLabels: Record<string, string> = {
  type: "Type",
  parent: "Parent",
  projectId: "Project",
  areaId: "Area",
  parentProjectId: "Parent project",
  questGroupId: "Quest",
  notes: "Notes",
};
const firstWritingField =
  ".workspace-form :is(input:not([type]), input[type='text'], textarea):not([data-repeat-skip-focus])";
const pendingIntentStoragePrefix = "momentum:workspace-create-intent:";

type PendingWorkspaceIntent = {
  id: string;
  input: string;
  fields: Array<[string, FormDataEntryValue]>;
};

function readPendingWorkspaceIntent(
  storageKey: string,
): PendingWorkspaceIntent | null {
  if (typeof window === "undefined") return null;
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(storageKey) ?? "null",
    ) as Partial<PendingWorkspaceIntent> | null;
    if (
      !parsed ||
      typeof parsed.id !== "string" ||
      typeof parsed.input !== "string" ||
      !Array.isArray(parsed.fields)
    )
      return null;
    const fields = parsed.fields.filter(
      (entry): entry is [string, FormDataEntryValue] =>
        Array.isArray(entry) &&
        typeof entry[0] === "string" &&
        (typeof entry[1] === "string" || entry[1] instanceof File),
    );
    return fields.length
      ? { id: parsed.id, input: parsed.input, fields }
      : null;
  } catch {
    return null;
  }
}

function persistPendingWorkspaceIntent(
  storageKey: string,
  intent: PendingWorkspaceIntent,
) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(intent));
  } catch {
    // Browser storage is a recovery convenience, not a write dependency.
  }
}

function clearPendingWorkspaceIntent(storageKey: string) {
  try {
    window.localStorage.removeItem(storageKey);
  } catch {
    // Ignore private browsing/storage quota failures.
  }
}

function workspaceFormInput(fields: Iterable<[string, FormDataEntryValue]>) {
  return JSON.stringify(
    [...fields].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    ),
  );
}

export function WorkspaceForm({
  title,
  opener,
  onClose,
  onDismiss,
  children,
  afterActions,
  submitLabel,
  submitDisabled = false,
  repeatable = false,
  pendingIntentKey,
  onRecovered,
  onConflict,
  initialFocus,
  onSingleCreated,
  onSubmit,
}: {
  title: string;
  opener: HTMLElement | null;
  onClose: () => void;
  onDismiss?: () => void;
  children: ReactNode;
  /** Optional selectors and supplementary fields rendered below the actions. */
  afterActions?: ReactNode;
  submitLabel: string;
  submitDisabled?: boolean;
  repeatable?: boolean;
  pendingIntentKey?: string;
  onRecovered?: (fields: FormData) => void;
  onConflict?: (failure: WorkspaceWriteError) => void;
  initialFocus?: string;
  onSingleCreated?: (receipt: WorkspaceFormReceipt) => void;
  onSubmit: (
    fields: FormData,
    operationId: string,
  ) => Promise<void | WorkspaceFormReceipt>;
}) {
  const { save, pending, error } = useWorkspaceWrite();
  const [multiple, setMultiple] = useState(false);
  const [repeatFields, setRepeatFields] = useState<string[]>([
    "type",
    "parent",
    "projectId",
    "areaId",
    "parentProjectId",
    "questGroupId",
  ]);
  const [receipt, setReceipt] = useState<WorkspaceFormReceipt | null>(null);
  const operation = useRef<{ input: string; id: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const restoredIntent = useRef<PendingWorkspaceIntent | null>(null);
  const [recovered, setRecovered] = useState(false);
  const saving = useRef(false);
  const storageKey = pendingIntentKey
    ? `${pendingIntentStoragePrefix}${pendingIntentKey}:v1`
    : null;
  useEffect(() => {
    // A form can switch kind while it remains mounted. Never carry an
    // operation ID or recovery notice across those distinct intent keys.
    restoredIntent.current = null;
    operation.current = null;
    // The reset is intentional when the modal changes its replay namespace.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRecovered(false);
    if (!storageKey) return;
    const pendingIntent = readPendingWorkspaceIntent(storageKey);
    if (!pendingIntent || !formRef.current) return;
    restoredIntent.current = pendingIntent;
    operation.current = {
      input: workspaceFormInput(pendingIntent.fields),
      id: pendingIntent.id,
    };
    for (const [name, value] of pendingIntent.fields) {
      const control = formRef.current.elements.namedItem(name);
      if (
        control instanceof HTMLInputElement ||
        control instanceof HTMLTextAreaElement
      )
        control.value = String(value);
      else if (control instanceof HTMLSelectElement)
        control.value = String(value);
    }
    onRecovered?.(new FormData(formRef.current));
    setRecovered(true);
  }, [onRecovered, storageKey]);
  const close = useCallback(() => {
    if (!saving.current) (onDismiss ?? onClose)();
  }, [onClose, onDismiss]);
  const repeatControls = repeatable ? (
    <>
      <label className="repeat-create-toggle">
        <input
          type="checkbox"
          checked={multiple}
          disabled={pending}
          onChange={(event) => setMultiple(event.target.checked)}
        />
        Create multiple
      </label>
      {multiple && (
        <fieldset className="repeat-create-fields">
          <legend>Repeat fields</legend>
          <div className="repeat-create-options">
            {repeatSelections.map((name) => (
              <label key={name}>
                <input
                  type="checkbox"
                  checked={repeatFields.includes(name)}
                  disabled={pending}
                  onChange={(event) =>
                    setRepeatFields((current) =>
                      event.currentTarget.checked
                        ? [...new Set([...current, name])]
                        : current.filter((fieldName) => fieldName !== name),
                    )
                  }
                />
                {repeatFieldLabels[name]}
              </label>
            ))}
          </div>
          <span className="workspace-form-note" role="status">
            Repeats:{" "}
            {repeatFields.length
              ? repeatFields.map((name) => repeatFieldLabels[name]).join(", ")
              : "none"}
          </span>
        </fieldset>
      )}
    </>
  ) : null;
  const actions = (
    <div className="dialog-actions">
      <button
        className="secondary-button"
        type="button"
        disabled={pending}
        onClick={close}
      >
        Cancel
      </button>
      <button
        className="primary-button"
        type="submit"
        disabled={pending || submitDisabled}
      >
        {pending ? "Saving…" : submitLabel}
      </button>
    </div>
  );
  return (
    <Dialog
      title={title}
      opener={opener}
      onClose={close}
      initialFocus={
        initialFocus ??
        (repeatable
          ? firstWritingField
          : ".workspace-form :is(input, select, textarea)")
      }
    >
      <form
        className="workspace-form"
        ref={formRef}
        onSubmit={(event) => {
          event.preventDefault();
          if (submitDisabled || saving.current) return;
          const form = event.currentTarget;
          const fields = new FormData(form);
          const input = workspaceFormInput(fields.entries());
          if (!operation.current || operation.current.input !== input) {
            operation.current = { input, id: requestId() };
          }
          const id = operation.current.id;
          if (storageKey)
            persistPendingWorkspaceIntent(storageKey, {
              id,
              input,
              fields: [...fields.entries()],
            });
          void save(async () => {
            saving.current = true;
            try {
              const next = await onSubmit(fields, id);
              operation.current = null;
              restoredIntent.current = null;
              if (storageKey) clearPendingWorkspaceIntent(storageKey);
              if (repeatable && multiple) {
                form.reset();
                for (const name of repeatFields) {
                  const control = form.elements.namedItem(name);
                  if (control instanceof HTMLSelectElement)
                    control.value = String(fields.get(name) ?? "");
                }
                setReceipt(next ?? { message: "Created. Ready for another." });
                form.querySelector<HTMLElement>(firstWritingField)?.focus();
              } else {
                onClose();
                if (next) onSingleCreated?.(next);
              }
            } catch (failure) {
              if (
                failure instanceof WorkspaceWriteError &&
                failure.status === 409
              )
                onConflict?.(failure);
              throw failure;
            } finally {
              saving.current = false;
            }
          });
        }}
      >
        {children}
        {recovered && (
          <div className="workspace-notice" role="status">
            A previous create is ready to retry with the same request ID.
          </div>
        )}
        {receipt && (
          <div className="workspace-notice" role="status">
            <span>{receipt.message}</span>{" "}
            {receipt.href && (
              <Link href={receipt.href} onClick={close}>
                {receipt.linkLabel ?? "Open created item"}
              </Link>
            )}
          </div>
        )}
        {error && (
          <p className="workspace-notice" role="alert">
            {error}
          </p>
        )}
        {afterActions !== undefined ? (
          <>
            {actions}
            {afterActions}
            {repeatControls}
          </>
        ) : (
          <>
            {repeatControls}
            {actions}
          </>
        )}
      </form>
    </Dialog>
  );
}
