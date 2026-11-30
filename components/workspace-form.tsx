"use client";

import Link from "next/link";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Dialog, requestId } from "./camp";

export function field(values: FormData, name: string) {
  return String(values.get(name) ?? "");
}

export async function workspaceWrite(
  path: string,
  method: "POST" | "PATCH" | "DELETE",
  data: object,
) {
  const response = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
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
];
const firstWritingField =
  ".workspace-form :is(input:not([type]), input[type='text'], textarea):not([data-repeat-skip-focus])";

export function WorkspaceForm({
  title,
  opener,
  onClose,
  onDismiss,
  children,
  submitLabel,
  submitDisabled = false,
  repeatable = false,
  initialFocus,
  onSingleCreated,
  onSubmit,
}: {
  title: string;
  opener: HTMLElement | null;
  onClose: () => void;
  onDismiss?: () => void;
  children: ReactNode;
  submitLabel: string;
  submitDisabled?: boolean;
  repeatable?: boolean;
  initialFocus?: string;
  onSingleCreated?: (receipt: WorkspaceFormReceipt) => void;
  onSubmit: (
    fields: FormData,
    operationId: string,
  ) => Promise<void | WorkspaceFormReceipt>;
}) {
  const { save, pending, error } = useWorkspaceWrite();
  const [multiple, setMultiple] = useState(false);
  const [receipt, setReceipt] = useState<WorkspaceFormReceipt | null>(null);
  const operation = useRef<{ input: string; id: string } | null>(null);
  const saving = useRef(false);
  const close = useCallback(() => {
    if (!saving.current) (onDismiss ?? onClose)();
  }, [onClose, onDismiss]);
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
        onSubmit={(event) => {
          event.preventDefault();
          if (submitDisabled || saving.current) return;
          const form = event.currentTarget;
          const fields = new FormData(form);
          const input = JSON.stringify([...fields]);
          if (!operation.current || operation.current.input !== input) {
            operation.current = { input, id: requestId() };
          }
          const id = operation.current.id;
          void save(async () => {
            saving.current = true;
            try {
              const next = await onSubmit(fields, id);
              operation.current = null;
              if (repeatable && multiple) {
                form.reset();
                for (const name of repeatSelections) {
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
            } finally {
              saving.current = false;
            }
          });
        }}
      >
        {children}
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
        {repeatable && (
          <label className="repeat-create-toggle">
            <input
              type="checkbox"
              checked={multiple}
              disabled={pending}
              onChange={(event) => setMultiple(event.target.checked)}
            />
            Create multiple
          </label>
        )}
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
      </form>
    </Dialog>
  );
}
