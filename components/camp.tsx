"use client";

import {
  BookOpen,
  Check,
  ChevronRight,
  Home,
  Library as LibraryIcon,
  Moon,
  Plus,
  Search,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { SuccessToast, useSuccessToast } from "./success-toast";
import { usePathname, useRouter } from "next/navigation";
import { useFixtureData } from "./fixture-data";
import type { FixtureData } from "../lib/gallery-data";
import type { UnifiedSearchResponse, SearchType } from "../lib/search";
import type { CaptureKind, LibraryContentKind } from "../lib/library-kinds";
import {
  createContext,
  FormEvent,
  ReactNode,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { RecordContent, WorkshopContent } from "./screens";
import { LiveWorkshopContent } from "./live-workshop";
import {
  createCaptureRequestId,
  queuedCaptureNotice,
  submitCapture,
  type CaptureLibraryItem,
  type CaptureOutboxSyncResult,
} from "../lib/capture-outbox";
import { useCaptureSync } from "./use-capture-sync";
import {
  clearQuickCaptureDraft,
  readQuickCaptureDraft,
  writeQuickCaptureDraft,
  type QuickCaptureDraft,
} from "../lib/quick-capture-draft";

export type Capture = {
  id: string;
  text: string;
  context?: string;
  title?: string;
  kind?: LibraryContentKind;
  version?: number;
};

function toCapture(row: CaptureLibraryItem): Capture {
  return {
    id: row.id,
    text: row.body,
    context: row.userComment ?? undefined,
    title: row.title,
    kind: row.kind,
    version: row.version,
  };
}
export type RecordKind = "quest" | "agent" | "item" | "project";

export type SearchFixture = {
  id: string;
  kind: RecordKind;
  label: string;
  meta: string;
  searchText?: string;
};

function searchFixturesFor(data: FixtureData): SearchFixture[] {
  return [
    ...data.quests.map((quest) => ({
      id: quest.id,
      kind: "quest" as const,
      label: quest.title,
      meta: `Quest · ${quest.status}`,
      searchText: `${quest.project} ${quest.description} ${quest.owner}`,
    })),
    ...data.projects.map((project) => ({
      id: project.id,
      kind: "project" as const,
      label: project.name,
      meta: "Project · " + project.status,
      searchText: project.description,
    })),
    ...data.agents.map((agent) => ({
      id: agent.id,
      kind: "agent" as const,
      label: agent.name,
      meta: `Crew · ${agent.status}`,
      searchText: `${agent.role} ${agent.purpose} ${agent.tools.join(" ")}`,
    })),
    ...data.libraryItems.map((item) => ({
      id: item.id,
      kind: "item" as const,
      label: item.title,
      meta: `Library · ${item.kind}`,
      searchText: `${item.source} ${item.detail} ${item.project ?? ""}`,
    })),
  ];
}

export function requestId() {
  const bytes = new Uint8Array(16);
  window.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function readLibrary(
  query = "",
  status: "active" | "archived" = "active",
  signal?: AbortSignal,
) {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (status === "archived") params.set("status", status);
  const response = await fetch(`/api/library?${params}`, {
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error("Library could not be loaded.");
  const { items } = (await response.json()) as { items: CaptureLibraryItem[] };
  return items.map(toCapture);
}

type CampContextValue = {
  captures: Capture[];
  gallery: boolean;
  capturesLoading: boolean;
  capturesError: string | null;
  refreshCaptures: () => Promise<Capture[]>;
  captureSyncResult: CaptureOutboxSyncResult | null;
  syncQueuedCaptures: () => Promise<CaptureOutboxSyncResult>;
  persistCapture: (
    text: string,
    context?: string,
    requestId?: string,
    kind?: CaptureKind,
  ) => Promise<Capture>;
  openCapture: () => void;
  openSearch: () => void;
  showRecord: (kind: RecordKind, id: string) => void;
  openWorkshop: () => void;
  openCompanionWorkshop: (agentId: string, agentName: string) => void;
  undoCapture: (id: string) => Promise<void>;
  archiveRevision: number;
  offlineReconnected: boolean;
  reconnectOffline: () => void;
};

const CampContext = createContext<CampContextValue | null>(null);

export function useCamp() {
  const value = useContext(CampContext);
  if (!value) throw new Error("useCamp must be used inside CampProvider");
  return value;
}

export function useSearchShortcut(openSearch: () => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openSearch();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [enabled, openSearch]);
}

type Overlay =
  | { type: "capture"; historyId?: string }
  | { type: "search" }
  | { type: "workshop"; agentId?: string; agentName?: string }
  | { type: "record"; kind: RecordKind; id: string };

export function CampProvider({
  children,
  offlineDemo = false,
  blockedTool,
  workspaceOnly = false,
}: {
  children: ReactNode;
  offlineDemo?: boolean;
  blockedTool?: string;
  workspaceOnly?: boolean;
}) {
  const pathname = usePathname();
  const galleryRoute = pathname.startsWith("/fixtures");
  const [captures, setCaptures] = useState<Capture[]>([]);
  const [capturesLoading, setCapturesLoading] = useState(!galleryRoute);
  const [capturesError, setCapturesError] = useState<string | null>(null);
  const [offlineReconnected, setOfflineReconnected] = useState(!offlineDemo);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const captureBackPending = useRef(false);
  const nextOverlayAfterBack = useRef<Overlay | null>(null);
  const refreshSequence = useRef(0);
  const [archiveRevision, setArchiveRevision] = useState(0);
  const refreshCaptures = useCallback(async () => {
    if (galleryRoute) return [];
    const sequence = ++refreshSequence.current;
    setCapturesLoading(true);
    setCapturesError(null);
    try {
      const next = await readLibrary();
      if (sequence === refreshSequence.current) setCaptures(next);
      return next;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Library could not be loaded.";
      if (sequence === refreshSequence.current) setCapturesError(message);
      throw error;
    } finally {
      if (sequence === refreshSequence.current) setCapturesLoading(false);
    }
  }, [galleryRoute]);
  useEffect(() => {
    if (pathname === "/library") {
      void Promise.resolve().then(() =>
        refreshCaptures().catch(() => undefined),
      );
    }
  }, [galleryRoute, pathname, refreshCaptures]);
  useEffect(() => {
    if (pathname !== "/library") return;
    const refresh = () => {
      void refreshCaptures().catch(() => undefined);
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [pathname, refreshCaptures]);
  const { result: captureSyncResult, sync: syncQueuedCaptures } =
    useCaptureSync(!galleryRoute, refreshCaptures);
  const leaveCapture = useCallback((next: Overlay | null) => {
    nextOverlayAfterBack.current = next;
    if (captureBackPending.current) return;
    captureBackPending.current = true;
    window.history.back();
  }, []);

  const openOverlay = useCallback(
    (next: Overlay) => {
      if (overlay?.type === "capture" && overlay.historyId) {
        if (next.type !== "capture") leaveCapture(next);
        return;
      }
      if (!overlay)
        setOpener(
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null,
        );
      if (next.type === "capture" && !galleryRoute) {
        const historyId = createCaptureRequestId();
        window.history.pushState({ momentumCapture: historyId }, "");
        setOverlay({ type: "capture", historyId });
        return;
      }
      setOverlay(next);
    },
    [galleryRoute, leaveCapture, overlay],
  );
  useEffect(() => {
    if (galleryRoute) return;
    const restore = () => {
      const historyId: unknown = window.history.state?.momentumCapture;
      const next = nextOverlayAfterBack.current;
      nextOverlayAfterBack.current = null;
      captureBackPending.current = false;
      if (typeof historyId === "string") {
        setOverlay({ type: "capture", historyId });
      } else {
        setOverlay((current) => (current?.type === "capture" ? next : current));
      }
    };
    // A reload keeps the current history entry. A new visit starts closed.
    restore();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [galleryRoute, pathname]);
  const closeOverlay = useCallback(() => {
    if (overlay?.type === "capture" && overlay.historyId) {
      if (window.history.state?.momentumCapture === overlay.historyId)
        leaveCapture(null);
      return;
    }
    setOverlay((current) => (current === overlay ? null : current));
  }, [leaveCapture, overlay]);

  const value = useMemo<CampContextValue>(
    () => ({
      captures,
      gallery: galleryRoute,
      capturesLoading,
      capturesError,
      refreshCaptures,
      captureSyncResult,
      syncQueuedCaptures,
      archiveRevision,
      persistCapture: async (text, context, idempotencyKey, kind) => {
        if (galleryRoute) {
          const capture = { id: `capture-${Date.now()}`, text, context };
          setCaptures((items) => [capture, ...items]);
          return capture;
        }
        const outcome = await submitCapture({
          requestId: idempotencyKey ?? createCaptureRequestId(),
          text,
          context,
          kind,
        });
        if (outcome.status !== "saved") {
          if (outcome.durable && outcome.status === "deferred")
            throw new Error(queuedCaptureNotice);
          const detail = outcome.durable
            ? " Your draft is still on this device."
            : " The draft could not be kept on this device.";
          throw new Error(outcome.message + detail);
        }
        const capture = toCapture(outcome.item);
        refreshSequence.current += 1;
        setCaptures((items) => [
          capture,
          ...items.filter((item) => item.id !== capture.id),
        ]);
        setCapturesError(null);
        setCapturesLoading(false);
        if (pathname === "/library")
          void refreshCaptures().catch(() => undefined);
        return capture;
      },
      openCapture: () => openOverlay({ type: "capture" }),
      openSearch: () => openOverlay({ type: "search" }),
      showRecord: (kind, id) => openOverlay({ type: "record", kind, id }),
      openWorkshop: () => openOverlay({ type: "workshop" }),
      openCompanionWorkshop: (agentId, agentName) =>
        openOverlay({ type: "workshop", agentId, agentName }),
      undoCapture: async (id) => {
        if (!galleryRoute) {
          const response = await fetch(
            `/api/library/${encodeURIComponent(id)}`,
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ version: 1, status: "archived" }),
            },
          );
          if (!response.ok) {
            const current =
              response.status === 409 ? (await response.json()).item : null;
            if (current?.status !== "archived")
              throw new Error("Capture could not be undone.");
          }
          setArchiveRevision((value) => value + 1);
        }
        refreshSequence.current += 1;
        setCaptures((items) => items.filter((item) => item.id !== id));
        if (pathname === "/library")
          void refreshCaptures().catch(() => undefined);
      },
      offlineReconnected,
      reconnectOffline: () => setOfflineReconnected(true),
    }),
    [
      archiveRevision,
      captureSyncResult,
      syncQueuedCaptures,
      pathname,
      captures,
      capturesError,
      capturesLoading,
      galleryRoute,
      offlineReconnected,
      openOverlay,
      refreshCaptures,
    ],
  );

  return (
    <CampContext.Provider value={value}>
      {children}
      {!(workspaceOnly && galleryRoute) && (
        <OverlayLayer
          overlay={overlay}
          onClose={closeOverlay}
          opener={opener}
          offlineDemo={offlineDemo}
          blockedTool={blockedTool}
        />
      )}
    </CampContext.Provider>
  );
}

function OverlayLayer({
  overlay,
  onClose,
  opener,
  offlineDemo,
  blockedTool,
}: {
  overlay: Overlay | null;
  onClose: () => void;
  opener: HTMLElement | null;
  offlineDemo: boolean;
  blockedTool?: string;
}) {
  const {
    captures,
    gallery,
    persistCapture,
    undoCapture,
    offlineReconnected,
    reconnectOffline,
  } = useCamp();
  const router = useRouter();
  const [undoError, setUndoError] = useState(false);
  const [toast, setToast] = useState(false);
  const [captureSuccess, showCaptureSuccess] = useSuccessToast();
  const [lastCapture, setLastCapture] = useState<Capture | null>(null);
  if (!overlay && !toast && !captureSuccess) return null;
  return (
    <>
      {overlay?.type === "capture" && (
        <CaptureDialog
          opener={opener}
          onClose={onClose}
          offlineDemo={offlineDemo}
          reconnected={offlineReconnected}
          onReconnect={reconnectOffline}
          onSave={async (text, context, idempotencyKey, kind) => {
            const capture = await persistCapture(
              text,
              context,
              idempotencyKey,
              kind,
            );
            setUndoError(false);
            setLastCapture(capture);
            setToast(true);
            if (!gallery)
              showCaptureSuccess(
                capture.kind === "Review"
                  ? "Added to Review inbox"
                  : "Saved to Library",
              );
          }}
        />
      )}
      {overlay?.type === "search" && (
        <SearchDialog opener={opener} onClose={onClose} captures={captures} />
      )}
      {overlay?.type === "workshop" && (
        <Dialog title="Workshop" opener={opener} onClose={onClose}>
          {gallery ? (
            <WorkshopContent blockedTool={blockedTool} />
          ) : (
            <LiveWorkshopContent
              agentId={overlay.agentId}
              agentName={overlay.agentName}
            />
          )}
        </Dialog>
      )}
      {overlay?.type === "record" && (
        <Dialog title="Details" opener={opener} onClose={onClose} wide>
          {overlay.kind === "item" &&
          captures.some((capture) => capture.id === overlay.id) ? (
            <CaptureRecord
              capture={captures.find((capture) => capture.id === overlay.id)!}
              persistent={!gallery}
            />
          ) : (
            <RecordContent
              kind={overlay.kind}
              id={overlay.id}
              disconnected={!gallery}
            />
          )}
        </Dialog>
      )}
      {!gallery && (toast || captureSuccess) && (
        <SuccessToast message={captureSuccess} />
      )}
      {toast && lastCapture && (
        <div className="toast" role={gallery ? "status" : undefined}>
          {undoError && <span role="alert">Could not undo. Try again.</span>}
          {gallery && !undoError && (
            <span>Added to demo Library. Clears on reload.</span>
          )}
          {!gallery && (
            <Link
              className="toast-undo"
              href={
                lastCapture.kind === "Review"
                  ? `/movement/review?item=${encodeURIComponent(lastCapture.id)}`
                  : `/library/${encodeURIComponent(lastCapture.id)}`
              }
            >
              {lastCapture.kind === "Review"
                ? "Open review item"
                : "Open saved item"}
            </Link>
          )}
          {(gallery || lastCapture.version === 1) && (
            <button
              type="button"
              className="toast-undo"
              onClick={() => {
                void undoCapture(lastCapture.id)
                  .then(() => {
                    setToast(false);
                    showCaptureSuccess(null);
                    if (!gallery) router.refresh();
                  })
                  .catch(() => setUndoError(true));
              }}
            >
              Undo
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label="Dismiss notification"
            onClick={() => setToast(false)}
          >
            <X size={15} />
          </button>
        </div>
      )}
    </>
  );
}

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
          'button, input, textarea, select, [tabindex="0"]',
        ),
      ].filter((element) => !element.hasAttribute("disabled"));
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
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  opener: HTMLElement | null;
  wide?: boolean;
  initialFocus?: string;
}) {
  const ref = useDialogFocus(onClose, opener, initialFocus);
  return (
    <dialog
      className={`dialog ${wide ? "dialog-wide" : ""}`}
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

function emptyCaptureDraft(): QuickCaptureDraft {
  return {
    text: "",
    context: "",
    more: false,
    selectionStart: 0,
    selectionEnd: 0,
    requestId: createCaptureRequestId(),
  };
}

function CaptureDialog({
  onClose,
  onSave,
  opener,
  offlineDemo = false,
  reconnected = true,
  onReconnect,
}: {
  onClose: () => void;
  onSave: (
    text: string,
    context?: string,
    requestId?: string,
    kind?: CaptureKind,
  ) => Promise<void>;
  opener: HTMLElement | null;
  offlineDemo?: boolean;
  reconnected?: boolean;
  onReconnect?: () => void;
}) {
  const { gallery, captureSyncResult } = useCamp();
  const [draft, setDraft] = useState<QuickCaptureDraft>(
    () => (!gallery && readQuickCaptureDraft()) || emptyCaptureDraft(),
  );
  const { text, context, kind, more } = draft;
  const current = useRef(draft);
  const captureInput = useRef<HTMLTextAreaElement>(null);
  const [offlineError, setOfflineError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [replayNotice, setReplayNotice] = useState(false);
  const [draftStorageError, setDraftStorageError] = useState(false);
  useEffect(() => {
    const { selectionStart, selectionEnd } = current.current;
    const field = captureInput.current;
    if (!field) return;
    field.setSelectionRange(selectionStart, selectionEnd);
    const rememberSelection = () => {
      const draft = current.current;
      if (gallery || draft.text !== field.value) return;
      const next = {
        ...draft,
        selectionStart: field.selectionStart,
        selectionEnd: field.selectionEnd,
      };
      current.current = next;
      if (next.text || next.context) writeQuickCaptureDraft(next, true);
    };
    field.addEventListener("select", rememberSelection);
    window.addEventListener("pagehide", rememberSelection);
    return () => {
      field.removeEventListener("select", rememberSelection);
      window.removeEventListener("pagehide", rememberSelection);
    };
  }, [gallery]);
  function update(patch: Partial<QuickCaptureDraft>, content = false) {
    const previous = current.current;
    const next = { ...previous, ...patch };
    if (
      Object.entries(patch).every(
        ([key, value]) => previous[key as keyof QuickCaptureDraft] === value,
      )
    )
      return;
    if (content) next.requestId = createCaptureRequestId();
    current.current = next;
    setDraft(next);
    if (!gallery) {
      const ok =
        next.text || next.context
          ? writeQuickCaptureDraft(next, !content)
          : clearQuickCaptureDraft(previous.requestId);
      setDraftStorageError(!ok);
    }
  }
  useEffect(() => {
    if (gallery || saving || !captureSyncResult?.acknowledged.length) return;
    void Promise.resolve().then(() => {
      if (
        !captureSyncResult.acknowledged.some(
          ({ record }) => record.requestId === current.current.requestId,
        )
      )
        return;
      current.current = emptyCaptureDraft();
      setDraft(current.current);
      setSaveError(null);
      setReplayNotice(true);
    });
  }, [captureSyncResult, gallery, saving]);
  return (
    <Dialog
      title="Quick capture"
      opener={opener}
      onClose={onClose}
      initialFocus="#capture-input"
    >
      <form
        className="capture-form"
        onSubmit={async (event: FormEvent) => {
          event.preventDefault();
          if (!text.trim() || saving) return;
          if (offlineDemo && !reconnected) {
            setOfflineError(true);
            return;
          }
          const submitted = current.current;
          setSaving(true);
          setSaveError(null);
          setReplayNotice(false);
          try {
            await onSave(
              submitted.text,
              submitted.context || undefined,
              submitted.requestId,
              submitted.kind,
            );
            if (!gallery) clearQuickCaptureDraft(submitted.requestId);
            if (current.current.requestId === submitted.requestId) onClose();
          } catch (error) {
            setSaveError(
              error instanceof Error
                ? error.message
                : "Capture could not be saved.",
            );
          } finally {
            setSaving(false);
          }
        }}
      >
        <label htmlFor="capture-input">What did you find?</label>
        <textarea
          id="capture-input"
          ref={captureInput}
          value={text}
          onChange={(event) => {
            const { value, selectionStart, selectionEnd } = event.target;
            update({ text: value, selectionStart, selectionEnd }, true);
          }}
          onSelect={({ currentTarget: { selectionStart, selectionEnd } }) =>
            update({ selectionStart, selectionEnd })
          }
          placeholder="A thought, link, task, or something to remember…"
          required
        />
        <button
          type="button"
          className="optional-toggle"
          aria-expanded={more}
          onClick={() => update({ more: !more })}
        >
          <Sparkles size={15} /> {more ? "Hide Details" : "Details"}
        </button>
        {more && (
          <>
            {!gallery && (
              <label>
                Save as
                <select
                  value={kind ?? ""}
                  onChange={(event) =>
                    update(
                      {
                        kind:
                          event.target.value === "Review"
                            ? "Review"
                            : undefined,
                      },
                      true,
                    )
                  }
                >
                  <option value="">Note or link</option>
                  <option value="Review">Review</option>
                </select>
              </label>
            )}
            <label htmlFor="capture-context" className="muted">
              Why it matters
            </label>
            <input
              id="capture-context"
              value={context}
              onChange={(event) =>
                update({ context: event.target.value }, true)
              }
              placeholder="A note for future you…"
            />
          </>
        )}
        {more && (text || context) && (
          <button
            type="button"
            className="button button-ghost"
            onClick={() => {
              if (!gallery)
                setDraftStorageError(
                  !clearQuickCaptureDraft(current.current.requestId),
                );
              current.current = emptyCaptureDraft();
              setDraft(current.current);
              setSaveError(null);
            }}
          >
            Discard draft
          </button>
        )}
        <div className="dialog-actions capture-dialog-actions">
          <button
            className="button button-primary"
            type="submit"
            disabled={!text.trim() || saving}
          >
            <Check size={16} />{" "}
            {saving
              ? "Saving…"
              : offlineError && reconnected
                ? "Retry save"
                : "Save"}
          </button>
          <button
            className="button button-ghost"
            type="button"
            onClick={onClose}
          >
            Cancel
          </button>
        </div>
        {offlineDemo && !reconnected && (
          <div className="offline-callout">
            <strong>Offline</strong>
            {offlineError ? (
              <p role="alert">
                Still offline. Your draft is here. Reconnect to retry.
              </p>
            ) : (
              <p>Reconnect to save this draft to the demo Library.</p>
            )}
            <button
              type="button"
              className="button button-ghost"
              onClick={onReconnect}
            >
              Simulate reconnection
            </button>
          </div>
        )}
        {reconnected && offlineError && (
          <p className="form-note" role="status">
            Connection restored. Retry save to finish this capture.
          </p>
        )}
        {replayNotice && (
          <p className="form-note" role="status">
            Saved queued capture to Library.
          </p>
        )}
        {saveError && (
          <p className="form-note" role="alert">
            {saveError} Your draft remains unchanged. Retry when the Library is
            available.
          </p>
        )}
        {draftStorageError && (
          <p className="form-note" role="alert">
            This browser could not keep the draft on this device.
          </p>
        )}
        <p className="form-note">
          {gallery
            ? "Demo capture · changes are local to this walkthrough."
            : "No category required. Saved to your private Library on this network."}
        </p>
      </form>
    </Dialog>
  );
}

function CaptureRecord({
  capture,
  persistent = false,
}: {
  capture: Capture;
  persistent?: boolean;
}) {
  return (
    <div className="capture-record">
      <span className="eyebrow">
        {persistent ? "Saved Library item" : "Captured this session"}
      </span>
      <h2>Saved thought</h2>
      <p className="capture-raw">{capture.text}</p>
      {capture.context && (
        <>
          <h3>Context</h3>
          <p>{capture.context}</p>
        </>
      )}
      <div className="demo-callout">
        {persistent
          ? "Saved to your private Library on this network."
          : "Demo fixture · this item clears when the page reloads."}
      </div>
    </div>
  );
}

type SearchKind = Exclude<SearchType, "all">;
type SearchResult = {
  id: string;
  kind: SearchKind;
  label: string;
  meta: string;
  source?: string;
  updatedAt?: string;
  tags?: string[];
};
type PeopleOption = { id: string; displayName: string };
type PeopleSearchResult = PeopleOption & {
  organization: string | null;
  contactChannels?: Array<{ kind: string; value: string; label?: string }>;
};
type SearchContext = {
  version: 1;
  path: string;
  scope: "workspace" | "people";
  query: string;
  filter: SearchType;
  tag: string;
  includeArchived: boolean;
  selectedResultId: string | null;
};
const searchContextKey = "momentum:search-context";
function readSearchContext(pathname: string): Partial<SearchContext> | null {
  if (typeof window === "undefined" || pathname !== "/library") return null;
  try {
    const raw = window.sessionStorage.getItem(searchContextKey);
    if (!raw) return null;
    const context = JSON.parse(raw) as Partial<SearchContext>;
    return context.version === 1 && context.scope === "workspace"
      ? context
      : null;
  } catch {
    return null;
  }
}
function workspaceStatus(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
}

function searchApiResults(payload: UnifiedSearchResponse): SearchResult[] {
  const library = payload.library.map((row) => ({
    id: row.id,
    kind: row.kind.toLowerCase() as Lowercase<LibraryContentKind>,
    label: row.title,
    tags: row.tags,
    meta: `Library · ${row.kind}${row.status === "archived" ? " · Archived" : ""}`,
    source: row.source,
    updatedAt: row.updatedAt,
  }));
  const projects = payload.projects.map((row) => ({
    id: row.id,
    kind: "project" as const,
    label: row.title,
    meta: `Project · ${workspaceStatus(row.status)}`,
  }));
  const quests = payload.quests.map((row) => ({
    id: row.id,
    kind: "quest" as const,
    label: row.title,
    meta: `Quest · ${workspaceStatus(row.status)}`,
  }));
  return [...library, ...projects, ...quests];
}

function SearchResultRow({
  result,
  onClose,
  selected = false,
  onSelect,
}: {
  result: SearchResult;
  onClose: () => void;
  selected?: boolean;
  onSelect?: (result: SearchResult) => void;
}) {
  const content = (
    <>
      <span>
        <b>{result.label}</b>
        <small>
          {result.meta}
          {result.updatedAt &&
            " · " + new Date(result.updatedAt).toLocaleDateString()}
        </small>
        {result.source && <small>{result.source}</small>}
        {result.tags?.length ? (
          <small className="search-result-tags">
            {result.tags.map((tag) => `#${tag}`).join("  ")}
          </small>
        ) : null}
      </span>
      <ChevronRight size={17} aria-hidden="true" />
    </>
  );
  const prefix =
    result.kind === "project"
      ? "/quests/projects"
      : result.kind === "quest"
        ? "/quests"
        : "/library";
  return (
    <Link
      href={`${prefix}/${encodeURIComponent(result.id)}`}
      className={`search-result${selected ? " selected" : ""}`}
      aria-current={selected ? "true" : undefined}
      onClick={() => {
        onSelect?.(result);
        onClose();
      }}
    >
      {content}
    </Link>
  );
}

function GallerySearchContent({
  query,
  setQuery,
  fixtureData,
  captures,
  showRecord,
}: {
  query: string;
  setQuery: (value: string) => void;
  fixtureData: FixtureData;
  captures: Capture[];
  showRecord: (kind: RecordKind, id: string) => void;
}) {
  const fixtureResults = searchFixturesFor(fixtureData);
  const localResults: SearchFixture[] = captures.map((capture) => ({
    id: capture.id,
    kind: "item",
    label: capture.text,
    meta: "Library · Captured this session",
    searchText: capture.context ?? "",
  }));
  const results = [...fixtureResults, ...localResults]
    .filter((item) =>
      `${item.label} ${item.meta} ${item.searchText ?? ""}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    )
    .slice(0, 10);
  return (
    <>
      <label className="sr-only" htmlFor="search-input">
        Search projects, quests, crew and library
      </label>
      <div className="search-field">
        <Search size={18} aria-hidden="true" />
        <input
          id="search-input"
          autoComplete="off"
          placeholder="Quests, crew, library…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="search-results" aria-live="polite">
        {results.length ? (
          results.map((result) => (
            <button
              type="button"
              className="search-result"
              key={`${result.kind}-${result.id}`}
              onClick={() => showRecord(result.kind, result.id)}
            >
              <span>
                <b>{result.label}</b>
                <small>{result.meta}</small>
              </span>
              <ChevronRight size={17} aria-hidden="true" />
            </button>
          ))
        ) : (
          <p className="muted search-empty">
            {query.trim()
              ? "Nothing matched."
              : "Enter a word or URL to search."}
          </p>
        )}
      </div>
    </>
  );
}

function PeopleSearchResultRow({
  result,
  includeContacts,
  onClose,
}: {
  result: PeopleSearchResult;
  includeContacts: boolean;
  onClose: () => void;
}) {
  return (
    <Link
      href={`/library?view=people&person=${encodeURIComponent(result.id)}`}
      className="search-result"
      onClick={onClose}
    >
      <span>
        <b>{result.displayName}</b>
        {result.organization && <small>{result.organization}</small>}
        {includeContacts && result.contactChannels?.length ? (
          <small>
            {result.contactChannels
              .map(
                (channel) =>
                  `${channel.label ?? channel.kind}: ${channel.value}`,
              )
              .join(" · ")}
          </small>
        ) : null}
      </span>
      <ChevronRight size={17} aria-hidden="true" />
    </Link>
  );
}

function SearchDialog({
  onClose,
  captures,
  opener,
}: {
  onClose: () => void;
  captures: Capture[];
  opener: HTMLElement | null;
}) {
  const { showRecord, gallery } = useCamp();
  const fixtureData = useFixtureData();
  const pathname = usePathname();
  const navigatingRef = useRef(false);
  const [initialContext] = useState(() => readSearchContext(pathname));
  const [query, setQuery] = useState(initialContext?.query ?? "");
  const [searchScope, setSearchScope] = useState<"workspace" | "people">(
    initialContext?.scope ?? "workspace",
  );
  const [filter, setFilter] = useState<SearchType>(
    initialContext?.filter ?? "all",
  );
  const [tag, setTag] = useState(initialContext?.tag ?? "");
  const [includeArchived, setIncludeArchived] = useState(
    Boolean(initialContext?.includeArchived),
  );
  const [resultPage, setResultPage] = useState<{
    key: string;
    results: SearchResult[];
    limited?: boolean;
    error?: string;
    libraryUnavailable?: boolean;
    workspaceUnavailable?: boolean;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const [peopleOptions, setPeopleOptions] = useState<PeopleOption[]>([]);
  const [peopleOptionsLoading, setPeopleOptionsLoading] = useState(false);
  const [peopleOptionsError, setPeopleOptionsError] = useState<string | null>(
    null,
  );
  const [peopleIds, setPeopleIds] = useState<string[]>([]);
  const [peopleQuery, setPeopleQuery] = useState("");
  const [peopleIncludeContacts, setPeopleIncludeContacts] = useState(false);
  const [peopleResult, setPeopleResult] = useState<{
    loading: boolean;
    rows: PeopleSearchResult[];
    error: string | null;
    submitted: boolean;
  } | null>(null);
  const [selectedResultId, setSelectedResultId] = useState<string | null>(
    initialContext?.selectedResultId ?? null,
  );
  const peopleOptionsController = useRef<AbortController | null>(null);
  const peopleSearchSequence = useRef(0);
  const scopeInput = useRef<HTMLInputElement>(null);
  const handleClose = useCallback(() => {
    if (!navigatingRef.current) {
      try {
        window.sessionStorage.removeItem(searchContextKey);
      } catch {
        // Search remains usable when browser storage is unavailable.
      }
    }
    onClose();
  }, [onClose]);
  const saveContext = useCallback(
    (selected: string | null = selectedResultId) => {
      if (gallery || searchScope !== "workspace") return;
      try {
        const context: SearchContext = {
          version: 1,
          path: pathname,
          scope: searchScope,
          query,
          filter,
          tag,
          includeArchived,
          selectedResultId: selected,
        };
        window.sessionStorage.setItem(
          searchContextKey,
          JSON.stringify(context),
        );
      } catch {
        // Search remains usable when browser storage is unavailable.
      }
    },
    [
      filter,
      gallery,
      includeArchived,
      pathname,
      query,
      searchScope,
      selectedResultId,
      tag,
    ],
  );
  useEffect(() => {
    if (gallery || searchScope !== "workspace") return;
    saveContext();
  }, [gallery, saveContext, searchScope]);
  const selectResult = useCallback(
    (result: SearchResult) => {
      setSelectedResultId(result.id);
      saveContext(result.id);
      navigatingRef.current = true;
    },
    [saveContext],
  );
  const term = query.trim();
  const tagFilter = tag.trim();
  const workspaceOnly = filter === "project" || filter === "quest";
  const hasCriteria = Boolean(
    term || tagFilter || (!gallery && filter === "review"),
  );
  const searchKey = JSON.stringify([
    searchScope,
    term,
    filter,
    tagFilter,
    includeArchived,
    retry,
  ]);

  useEffect(() => {
    if (gallery || searchScope !== "workspace" || !hasCriteria) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams();
      if (term) params.set("q", term);
      params.set("type", filter);
      if (tagFilter) params.set("tag", tagFilter);
      if (includeArchived) params.set("includeArchived", "true");
      void fetch(`/api/search?${params}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (response) => {
          const payload = await response.json();
          if (!response.ok)
            throw new Error(
              typeof payload.error === "string"
                ? payload.error
                : "Search is unavailable.",
            );
          return payload as UnifiedSearchResponse;
        })
        .then((payload) => {
          const rows = searchApiResults(payload);
          if (controller.signal.aborted) return;
          setResultPage({
            key: searchKey,
            results: rows,
            limited: payload.limited,
            libraryUnavailable: payload.libraryUnavailable,
            workspaceUnavailable: payload.workspaceUnavailable,
          });
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          setResultPage({
            key: searchKey,
            results: [],
            error:
              error instanceof Error ? error.message : "Search is unavailable.",
          });
        });
    }, 120);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [
    filter,
    gallery,
    hasCriteria,
    includeArchived,
    searchKey,
    searchScope,
    tagFilter,
    term,
  ]);

  const page = resultPage?.key === searchKey ? resultPage : null;
  const isSearching =
    !gallery && searchScope === "workspace" && !page && hasCriteria;
  const normalResults = page?.results ?? [];
  const groups = [
    {
      kind: "library",
      label: "Library",
      results: normalResults.filter(
        (result) => result.kind === "note" || result.kind === "link",
      ),
    },
    {
      kind: "project",
      label: "Projects",
      results: normalResults.filter((result) => result.kind === "project"),
    },
    {
      kind: "quest",
      label: "Quests",
      results: normalResults.filter((result) => result.kind === "quest"),
    },
  ].filter((group) => group.results.length);
  const searchError =
    page?.error ??
    (page?.libraryUnavailable && page.workspaceUnavailable
      ? "Search is temporarily unavailable."
      : page?.libraryUnavailable
        ? "Library search is temporarily unavailable."
        : page?.workspaceUnavailable
          ? "Project and quest search is temporarily unavailable."
          : null);
  const retrySearch = () => setRetry((value) => value + 1);
  const clearPeopleResult = () => {
    peopleSearchSequence.current += 1;
    setPeopleResult(null);
  };

  const loadPeopleOptions = () => {
    peopleOptionsController.current?.abort();
    const controller = new AbortController();
    peopleOptionsController.current = controller;
    setPeopleOptionsLoading(true);
    setPeopleOptionsError(null);
    void fetch("/api/people/options", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok)
          throw new Error(
            typeof payload.error === "string"
              ? payload.error
              : "People options are unavailable.",
          );
        return payload as { people: PeopleOption[] };
      })
      .then((payload) => {
        if (controller.signal.aborted) return;
        setPeopleOptions(payload.people);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setPeopleOptions([]);
        setPeopleOptionsError(
          error instanceof Error
            ? error.message
            : "People options are unavailable.",
        );
      })
      .finally(() => {
        if (peopleOptionsController.current !== controller) return;
        peopleOptionsController.current = null;
        setPeopleOptionsLoading(false);
      });
  };

  useEffect(
    () => () => {
      peopleOptionsController.current?.abort();
    },
    [],
  );

  const focusScopeInput = (keyboardActivated: boolean) => {
    if (!keyboardActivated) return;
    window.requestAnimationFrame(() => scopeInput.current?.focus());
  };

  const enterPeopleSearch = (keyboardActivated = false) => {
    setSearchScope("people");
    setResultPage(null);
    setPeopleQuery("");
    setPeopleIds([]);
    setPeopleIncludeContacts(false);
    clearPeopleResult();
    loadPeopleOptions();
    focusScopeInput(keyboardActivated);
  };

  const enterWorkspaceSearch = (keyboardActivated = false) => {
    peopleOptionsController.current?.abort();
    peopleOptionsController.current = null;
    setPeopleOptionsLoading(false);
    setSearchScope("workspace");
    clearPeopleResult();
    setPeopleIds([]);
    setPeopleIncludeContacts(false);
    setResultPage(null);
    focusScopeInput(keyboardActivated);
  };

  const togglePerson = (id: string) => {
    clearPeopleResult();
    setPeopleIds((current) =>
      current.includes(id)
        ? current.filter((value) => value !== id)
        : current.length >= 12
          ? current
          : [...current, id],
    );
  };

  const submitPeopleSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const selectedQuery = peopleQuery.trim();
    if (!selectedQuery || peopleIds.length === 0) return;
    const sequence = ++peopleSearchSequence.current;
    setPeopleResult({ loading: true, rows: [], error: null, submitted: true });
    void fetch("/api/search/people", {
      method: "POST",
      headers: { "content-type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({
        personIds: peopleIds,
        query: selectedQuery,
        includeContacts: peopleIncludeContacts,
      }),
    })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok)
          throw new Error(
            typeof payload.error === "string"
              ? payload.error
              : "People search is unavailable.",
          );
        return payload as { people: PeopleSearchResult[] };
      })
      .then((payload) => {
        if (sequence !== peopleSearchSequence.current) return;
        setPeopleResult({
          loading: false,
          rows: payload.people,
          error: null,
          submitted: true,
        });
      })
      .catch((error: unknown) => {
        if (sequence !== peopleSearchSequence.current) return;
        setPeopleResult({
          loading: false,
          rows: [],
          error:
            error instanceof Error
              ? error.message
              : "People search is unavailable.",
          submitted: true,
        });
      });
  };

  return (
    <Dialog
      title="Search"
      opener={opener}
      onClose={handleClose}
      initialFocus="#search-input"
    >
      <div className="search-form">
        {gallery ? (
          <GallerySearchContent
            query={query}
            setQuery={setQuery}
            fixtureData={fixtureData}
            captures={captures}
            showRecord={showRecord}
          />
        ) : (
          <>
            <div
              className="search-scope"
              role="group"
              aria-label="Search scope"
            >
              <button
                type="button"
                className="secondary-button"
                aria-pressed={searchScope === "workspace"}
                onClick={(event) => enterWorkspaceSearch(event.detail === 0)}
              >
                Workspace
              </button>
              <button
                type="button"
                className="secondary-button"
                aria-pressed={searchScope === "people"}
                onClick={(event) => enterPeopleSearch(event.detail === 0)}
              >
                People
              </button>
            </div>
            {searchScope === "people" ? (
              <form
                className="people-search-form"
                aria-label="Search selected people"
                onSubmit={submitPeopleSearch}
              >
                <p className="form-note">
                  Choose People explicitly before searching private identity
                  records.
                </p>
                {peopleOptionsLoading ? (
                  <p className="muted" role="status">
                    Loading People…
                  </p>
                ) : peopleOptionsError ? (
                  <p className="search-error" role="alert">
                    {peopleOptionsError}
                  </p>
                ) : peopleOptions.length ? (
                  <fieldset className="people-search-options">
                    <legend>People to search ({peopleIds.length}/12)</legend>
                    {peopleOptions.map((person) => (
                      <label key={person.id}>
                        <input
                          type="checkbox"
                          checked={peopleIds.includes(person.id)}
                          onChange={() => togglePerson(person.id)}
                        />
                        {person.displayName}
                      </label>
                    ))}
                  </fieldset>
                ) : (
                  <p className="muted search-empty">No People records yet.</p>
                )}
                <label className="sr-only" htmlFor="search-input">
                  Search selected People
                </label>
                <div className="search-field">
                  <Search size={18} aria-hidden="true" />
                  <input
                    id="search-input"
                    autoComplete="off"
                    type="search"
                    enterKeyHint="search"
                    ref={scopeInput}
                    placeholder="Search selected People…"
                    value={peopleQuery}
                    onChange={(event) => {
                      setPeopleQuery(event.target.value);
                      clearPeopleResult();
                    }}
                  />
                </div>
                <label className="search-check">
                  <input
                    type="checkbox"
                    checked={peopleIncludeContacts}
                    onChange={(event) => {
                      setPeopleIncludeContacts(event.target.checked);
                      clearPeopleResult();
                    }}
                  />{" "}
                  Include contact details in this search
                </label>
                <button
                  type="submit"
                  className="primary-button"
                  disabled={!peopleIds.length || !peopleQuery.trim()}
                >
                  Search selected People
                </button>
                <div className="search-results" aria-live="polite">
                  {peopleResult?.loading ? (
                    <p className="muted search-empty" role="status">
                      Searching People…
                    </p>
                  ) : null}
                  {peopleResult?.error ? (
                    <p className="search-error" role="alert">
                      {peopleResult.error}
                    </p>
                  ) : null}
                  {!peopleResult?.loading && peopleResult?.rows.length
                    ? peopleResult.rows.map((result) => (
                        <PeopleSearchResultRow
                          key={result.id}
                          result={result}
                          includeContacts={peopleIncludeContacts}
                          onClose={onClose}
                        />
                      ))
                    : null}
                  {!peopleResult?.loading &&
                  peopleResult?.submitted &&
                  !peopleResult.error &&
                  !peopleResult.rows.length ? (
                    <p className="muted search-empty">Nothing matched.</p>
                  ) : null}
                </div>
              </form>
            ) : (
              <>
                <label className="sr-only" htmlFor="search-input">
                  Search your Library, projects, and quests
                </label>
                <div className="search-field">
                  <Search size={18} aria-hidden="true" />
                  <input
                    id="search-input"
                    autoComplete="off"
                    ref={scopeInput}
                    placeholder="Search Library, projects, quests…"
                    value={query}
                    onChange={(event) => {
                      if (event.target.value.trim() !== term)
                        setResultPage(null);
                      if (event.target.value.trim() !== term)
                        setSelectedResultId(null);
                      setQuery(event.target.value);
                    }}
                  />
                </div>
                <div
                  className="search-filters"
                  role="group"
                  aria-label="Search filters"
                >
                  <div className="search-type-filter">
                    <label htmlFor="search-type">Type</label>
                    <select
                      id="search-type"
                      value={filter}
                      onChange={(event) => {
                        const next = event.target.value as SearchType;
                        setResultPage(null);
                        setSelectedResultId(null);
                        setFilter(next);
                        if (next === "project" || next === "quest") {
                          setTag("");
                        }
                      }}
                    >
                      <option value="all">All</option>
                      <option value="note">Notes</option>
                      <option value="link">Links</option>
                      {!gallery && <option value="review">Review items</option>}
                      <option value="project">Projects</option>
                      <option value="quest">Quests</option>
                    </select>
                  </div>
                  <label>
                    Tag
                    <input
                      value={tag}
                      disabled={workspaceOnly}
                      placeholder="Any tag"
                      onChange={(event) => {
                        if (event.target.value.trim() !== tagFilter)
                          setResultPage(null);
                        if (event.target.value.trim() !== tagFilter)
                          setSelectedResultId(null);
                        setTag(event.target.value);
                      }}
                    />
                  </label>
                  <label className="search-check">
                    <input
                      type="checkbox"
                      checked={includeArchived}
                      onChange={(event) => {
                        setResultPage(null);
                        setSelectedResultId(null);
                        setIncludeArchived(event.target.checked);
                      }}
                    />{" "}
                    Include archived
                  </label>
                </div>
                <div className="search-results" aria-live="polite">
                  {isSearching ? (
                    <p className="muted search-empty">Searching…</p>
                  ) : null}
                  {searchError && (
                    <div className="search-error">
                      <p role="alert">{searchError}</p>
                      <button
                        type="button"
                        className="button button-ghost"
                        onClick={retrySearch}
                      >
                        Retry
                      </button>
                    </div>
                  )}
                  {!isSearching && groups.length
                    ? groups.map((group) => (
                        <section
                          className="search-group"
                          key={group.kind}
                          aria-labelledby={`search-group-${group.kind}`}
                        >
                          <h3 id={`search-group-${group.kind}`}>
                            {group.label}
                          </h3>
                          {group.results.map((result) => (
                            <SearchResultRow
                              key={`${result.kind}-${result.id}`}
                              result={result}
                              onClose={handleClose}
                              selected={selectedResultId === result.id}
                              onSelect={selectResult}
                            />
                          ))}
                        </section>
                      ))
                    : null}
                  {!isSearching && !groups.length && !searchError ? (
                    <p className="muted search-empty">
                      {hasCriteria
                        ? "Nothing matched."
                        : "Enter a word, URL, or tag to search."}
                    </p>
                  ) : null}
                  {page?.limited ? (
                    <p className="form-note">
                      Showing the first 10 Library matches. Refine your search
                      for more.
                    </p>
                  ) : null}
                </div>
              </>
            )}
          </>
        )}
        <p className="form-note">Ctrl/Cmd + K · Escape to close</p>
      </div>
    </Dialog>
  );
}

function NavIcon({ name }: { name: string }) {
  const props = { size: 18, strokeWidth: 1.8, "aria-hidden": true as const };
  if (name === "quests") return <BookOpen {...props} />;
  if (name === "crew") return <Users {...props} />;
  if (name === "library") return <LibraryIcon {...props} />;
  return <Home {...props} />;
}

const navItems = [
  { href: "/", label: "Hideout", icon: "home" },
  { href: "/quests", label: "Quests", icon: "quests" },
  { href: "/crew", label: "Crew", icon: "crew" },
  { href: "/library", label: "Library", icon: "library" },
];

const utilitySections = new Map([
  ["/capture", "Capture"],
  ["/share", "Capture"],
  ["/runs", "Runs"],
]);

export function AppChrome({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { openCapture, openSearch } = useCamp();
  const section = navItems.find(
    ({ href }) =>
      href !== "/" && (pathname === href || pathname.startsWith(href + "/")),
  );
  const breadcrumb =
    utilitySections.get(pathname) ??
    (pathname.startsWith("/runs/")
      ? "Runs / Run detail"
      : pathname.startsWith("/quests/projects/")
        ? "Quests / Project"
        : pathname.startsWith("/quests/recurrence")
          ? "Quests / Recurrence"
          : pathname.startsWith("/quests/")
            ? "Quests / Quest"
            : pathname.startsWith("/library/")
              ? "Library / Saved item"
              : (section?.label ?? "Hideout"));
  const galleryRoute = pathname.startsWith("/fixtures");
  useSearchShortcut(openSearch, !galleryRoute);
  if (galleryRoute) return <>{children}</>;
  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Primary navigation">
        <Link href="/" className="brand">
          <span className="brand-mark">
            <Sparkles size={21} />
          </span>
          <span>Momentum</span>
        </Link>
        <nav className="sidebar-nav">
          {navItems.map((item) => {
            const active =
              item.href === "/"
                ? pathname === "/"
                : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`nav-link ${active ? "active" : ""}`}
                aria-current={active ? "page" : undefined}
              >
                <NavIcon name={item.icon} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
        <div className="sidebar-bottom">
          <button
            type="button"
            className="capture-button"
            onClick={openCapture}
          >
            <Plus size={17} />
            Quick capture
          </button>
        </div>
      </aside>
      <header className="topbar">
        <div className="crumb">
          <Moon size={16} aria-hidden="true" />
          <span>Your camp</span>
          <b>/</b>
          <strong>{breadcrumb}</strong>
        </div>
        <div className="top-actions">
          <Link className="demo-chip" href="/fixtures">
            DEMO
          </Link>
          <button
            className="top-icon"
            type="button"
            onClick={openSearch}
            aria-label="Search"
          >
            <Search size={19} />
          </button>
          <button
            className="button button-primary top-capture"
            type="button"
            onClick={openCapture}
            aria-label="Capture"
          >
            <Plus size={17} />
            <span className="capture-label">Capture</span>
          </button>
        </div>
      </header>
      <main className="main-content">{children}</main>
      <nav className="bottom-nav" aria-label="Main navigation">
        {navItems.map((item) => {
          const active =
            item.href === "/"
              ? pathname === "/"
              : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`bottom-link ${active ? "active" : ""}`}
              aria-current={active ? "page" : undefined}
            >
              <NavIcon name={item.icon} />
              <span>{item.label}</span>
            </Link>
          );
        })}
        <button
          type="button"
          className="bottom-link capture-link"
          onClick={openCapture}
        >
          <Plus size={18} />
          <span>Capture</span>
        </button>
      </nav>
    </div>
  );
}
