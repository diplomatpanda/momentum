"use client";

import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

function useDialogFocus(
  onClose: () => void,
  opener: HTMLElement | null,
  initialFocus?: string,
) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const first = initialFocus
      ? dialog.querySelector<HTMLElement>(initialFocus)
      : dialog.querySelector<HTMLElement>(
          'button, input, textarea, [tabindex="0"]',
        );
    first?.focus();
    let composing = false;
    const startComposition = () => {
      composing = true;
    };
    const endComposition = () => {
      composing = false;
    };
    const onCancel = (event: Event) => {
      event.preventDefault();
      if (!composing) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.isComposing &&
        !composing &&
        !event.defaultPrevented
      ) {
        // A populated native search input clears itself on Escape before the
        // dialog gets a cancel event. Honor the dialog's close shortcut.
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const controls = [
        ...dialog.querySelectorAll<HTMLElement>(
          'button, input, textarea, select, a[href], [tabindex="0"]',
        ),
      ].filter(
        (element) =>
          !element.hasAttribute("disabled") &&
          element.getClientRects().length > 0,
      );
      if (!controls.length) return;
      const firstControl = controls[0];
      const lastControl = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === firstControl) {
        event.preventDefault();
        lastControl.focus();
      } else if (!event.shiftKey && document.activeElement === lastControl) {
        event.preventDefault();
        firstControl.focus();
      }
    };
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("keydown", onKeyDown);
    dialog.addEventListener("compositionstart", startComposition);
    dialog.addEventListener("compositionend", endComposition);
    return () => {
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("keydown", onKeyDown);
      dialog.removeEventListener("compositionstart", startComposition);
      dialog.removeEventListener("compositionend", endComposition);
      if (dialog.open) dialog.close();
      opener?.focus({ preventScroll: true });
    };
  }, [initialFocus, onClose, opener]);
  return ref;
}

export function Dialog({
  title,
  children,
  onClose,
  opener,
  wide = false,
  initialFocus,
  compactCapture = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  opener: HTMLElement | null;
  wide?: boolean;
  initialFocus?: string;
  compactCapture?: boolean;
}) {
  const ref = useDialogFocus(onClose, opener, initialFocus);
  return (
    <dialog
      className={`dialog${wide ? " dialog-wide" : ""}${compactCapture ? " compact-capture-dialog" : ""}`}
      aria-labelledby="dialog-title"
      ref={ref}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="dialog-title">{title}</h2>
        <button
          type="button"
          className="icon-button"
          onClick={onClose}
          aria-label="Close dialog"
        >
          <X size={18} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
