"use client";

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

export function WorkspaceForm({
  title,
  opener,
  onClose,
  onDismiss,
  children,
  submitLabel,
  submitDisabled = false,
  onSubmit,
}: {
  title: string;
  opener: HTMLElement | null;
  onClose: () => void;
  onDismiss?: () => void;
  children: ReactNode;
  submitLabel: string;
  submitDisabled?: boolean;
  onSubmit: (fields: FormData, operationId: string) => Promise<void>;
}) {
  const { save, pending, error } = useWorkspaceWrite();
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
      initialFocus=".workspace-form :is(input, select, textarea)"
    >
      <form
        className="workspace-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (submitDisabled) return;
          const fields = new FormData(event.currentTarget);
          const input = JSON.stringify([...fields]);
          if (!operation.current || operation.current.input !== input) {
            operation.current = { input, id: requestId() };
          }
          const id = operation.current.id;
          void save(async () => {
            saving.current = true;
            try {
              await onSubmit(fields, id);
              onClose();
            } finally {
              saving.current = false;
            }
          });
        }}
      >
        {children}
        {error && (
          <p className="workspace-notice" role="alert">
            {error}
          </p>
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
