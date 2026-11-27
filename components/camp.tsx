"use client";

import {
  BookOpen,
  Check,
  ChevronRight,
  Home,
  Library as LibraryIcon,
  MoreHorizontal,
  Plus,
  Search,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { SuccessToast, useSuccessToast } from "./success-toast";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useFixtureData } from "./fixture-data";
import type { FixtureData } from "../lib/gallery-data";
import type { UnifiedSearchResponse, SearchType } from "../lib/search";
import type { LibraryCardPage } from "../lib/library-cards";
import type { CaptureKind, LibraryContentKind } from "../lib/library-kinds";
import {
  createContext,
  FormEvent,
  ReactNode,
  Suspense,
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
  archiveCapture,
  createCaptureRequestId,
  discardCaptureFromOutbox,
  submitCapture,
  type CaptureLibraryItem,
  type CaptureOutboxSyncResult,
} from "../lib/capture-outbox";
import {
  captureAcknowledgement,
  captureSyncDisposition,
  interpretCaptureSubmission,
} from "../lib/capture-transition";
import { captureSizeError } from "../lib/capture-contract";
import { useCaptureSync } from "./use-capture-sync";
import { notifyLibraryCardsChanged } from "../lib/library-cards";

class CaptureSaveError extends Error {
  constructor(
    message: string,
    readonly requestId: string,
    readonly rejected: boolean,
  ) {
    super(message);
  }
}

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
  refreshCaptures: () => Promise<Capture[]>;
  captureSyncResult: CaptureOutboxSyncResult | null;
  syncQueuedCaptures: () => Promise<CaptureOutboxSyncResult>;
  persistCapture: (
    text: string,
    context?: string,
    requestId?: string,
    kind?: CaptureKind,
    originRequestId?: string,
  ) => Promise<Capture>;
  openCapture: () => void;
  openSearch: () => void;
  showRecord: (kind: RecordKind, id: string) => void;
  openWorkshop: () => void;
  openCompanionWorkshop: (agentId: string, agentName: string) => void;
  undoCapture: (capture: Pick<Capture, "id" | "version">) => Promise<void>;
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
  | { type: "search"; restore?: SearchReturn }
  | { type: "workshop"; agentId?: string; agentName?: string }
  | { type: "record"; kind: RecordKind; id: string };

type SearchReturn = {
  sourcePath?: string;
  query: string;
  filter: SearchType;
  tag: string;
  includeArchived: boolean;
  pages: number;
  row: string;
  scroll: number;
  resultsScroll: number;
};

const searchReturnKey = "momentumSearchReturn";

function saveSearchReturn(value: SearchReturn | null) {
  window.history.replaceState(
    { ...window.history.state, [searchReturnKey]: value },
    "",
  );
}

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
  const [offlineReconnected, setOfflineReconnected] = useState(!offlineDemo);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const captureBackPending = useRef(false);
  const nextOverlayAfterBack = useRef<Overlay | null>(null);
  const leaveCapture = useCallback((next: Overlay | null) => {
    nextOverlayAfterBack.current = next;
    if (captureBackPending.current) return;
    captureBackPending.current = true;
    window.history.back();
  }, []);
  const closeOverlay = useCallback(() => {
    if (overlay?.type === "capture" && overlay.historyId) {
      if (window.history.state?.momentumCapture === overlay.historyId)
        leaveCapture(null);
    } else {
      setOverlay((current) => (current === overlay ? null : current));
    }
  }, [leaveCapture, overlay]);
  useEffect(() => {
    if (galleryRoute) return;
    const restoreOverlay = (event?: PopStateEvent) => {
      const state = window.history.state;
      const id: unknown = state?.momentumCapture;
      const next = nextOverlayAfterBack.current;
      nextOverlayAfterBack.current = null;
      captureBackPending.current = false;
      if (typeof id === "string") {
        setOverlay((current) =>
          current?.type === "capture" && current.historyId === id
            ? current
            : { type: "capture", historyId: id },
        );
        return;
      }
      let restore = (event?.state ?? state)?.[
        searchReturnKey
      ] as SearchReturn | null;
      if (!restore && event) {
        try {
          const saved = window.sessionStorage.getItem(searchReturnKey);
          restore = saved ? (JSON.parse(saved) as SearchReturn) : null;
        } catch {
          restore = null;
        }
      }
      const returnedToSource =
        restore &&
        window.location.pathname === (restore.sourcePath ?? "/library")
          ? restore
          : null;
      setOverlay(
        (current) =>
          next ??
          (returnedToSource
            ? { type: "search", restore: returnedToSource }
            : current?.type === "capture" ||
                (event && current?.type === "search")
              ? null
              : current),
      );
    };
    restoreOverlay();
    window.addEventListener("popstate", restoreOverlay);
    return () => window.removeEventListener("popstate", restoreOverlay);
  }, [galleryRoute, pathname]);
  const refreshCaptures = useCallback(async () => {
    if (!galleryRoute) notifyLibraryCardsChanged();
    return [];
  }, [galleryRoute]);
  const { result: captureSyncResult, sync: syncQueuedCaptures } =
    useCaptureSync(!galleryRoute, refreshCaptures);
  const openOverlay = useCallback(
    (next: Overlay) => {
      if (overlay?.type === "capture" && overlay.historyId) {
        if (next.type !== "capture") leaveCapture(next);
        return;
      }
      if (
        next.type === "search" &&
        !next.restore &&
        !galleryRoute &&
        pathname === "/library"
      ) {
        try {
          const saved = window.sessionStorage.getItem(searchReturnKey);
          if (saved)
            next = {
              type: "search",
              restore: JSON.parse(saved) as SearchReturn,
            };
        } catch {
          // A new search remains available if session storage is blocked.
        }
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
    [galleryRoute, leaveCapture, overlay, pathname],
  );

  const value = useMemo<CampContextValue>(
    () => ({
      captures,
      gallery: galleryRoute,
      refreshCaptures,
      captureSyncResult,
      syncQueuedCaptures,
      persistCapture: async (
        text,
        context,
        idempotencyKey,
        kind,
        originRequestId,
      ) => {
        if (galleryRoute) {
          const capture = { id: `capture-${Date.now()}`, text, context };
          setCaptures((items) => [capture, ...items]);
          return capture;
        }
        const captureRequestId = idempotencyKey ?? createCaptureRequestId();
        const outcome = await submitCapture({
          requestId: captureRequestId,
          originRequestId,
          text,
          context,
          kind,
        });
        const transition = interpretCaptureSubmission(outcome);
        if (transition.kind !== "saved") {
          const detail =
            transition.kind === "queued"
              ? ""
              : transition.durable
                ? " Your draft is still on this device."
                : " The draft could not be kept on this device.";
          throw new CaptureSaveError(
            transition.message + detail,
            transition.requestId || captureRequestId,
            outcome.status === "rejected",
          );
        }
        const capture = toCapture(transition.item);
        setCaptures((items) =>
          galleryRoute
            ? [capture, ...items.filter((item) => item.id !== capture.id)]
            : [capture],
        );
        notifyLibraryCardsChanged();
        return capture;
      },
      openCapture: () => openOverlay({ type: "capture" }),
      openSearch: () => openOverlay({ type: "search" }),
      showRecord: (kind, id) => openOverlay({ type: "record", kind, id }),
      openWorkshop: () => openOverlay({ type: "workshop" }),
      openCompanionWorkshop: (agentId, agentName) =>
        openOverlay({ type: "workshop", agentId, agentName }),
      undoCapture: async (capture) => {
        if (!galleryRoute) {
          await archiveCapture(capture.id, capture.version ?? 1);
        }
        setCaptures((items) => items.filter((item) => item.id !== capture.id));
        notifyLibraryCardsChanged();
      },
      offlineReconnected,
      reconnectOffline: () => setOfflineReconnected(true),
    }),
    [
      captureSyncResult,
      syncQueuedCaptures,
      captures,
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
  const [captureSuccess, showCaptureSuccess] = useSuccessToast();
  const [captureReceipt, setCaptureReceipt] = useState<Capture | null>(null);
  if (!overlay && !captureReceipt && !captureSuccess) return null;
  return (
    <>
      {overlay?.type === "capture" && (
        <CaptureDialog
          opener={opener}
          onClose={onClose}
          offlineDemo={offlineDemo}
          reconnected={offlineReconnected}
          onReconnect={reconnectOffline}
          onSave={async (
            text,
            context,
            idempotencyKey,
            kind,
            originRequestId,
          ) => {
            const capture = await persistCapture(
              text,
              context,
              idempotencyKey,
              kind,
              originRequestId,
            );
            setUndoError(false);
            setCaptureReceipt(capture);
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
        <SearchDialog
          opener={opener}
          onClose={onClose}
          captures={captures}
          restore={overlay.restore}
        />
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
      {!gallery && captureSuccess && <SuccessToast message={captureSuccess} />}
      {captureReceipt && (
        <div className="toast" role={gallery ? "status" : undefined}>
          {undoError && <span role="alert">Could not undo. Try again.</span>}
          {gallery && !undoError && (
            <span>Added to demo Library. Clears on reload.</span>
          )}
          {!gallery && (
            <Link
              className="toast-undo"
              href={
                captureReceipt.kind === "Review"
                  ? `/movement/review?item=${encodeURIComponent(captureReceipt.id)}`
                  : `/library/${encodeURIComponent(captureReceipt.id)}`
              }
            >
              {captureReceipt.kind === "Review"
                ? "Open review item"
                : "Open saved item"}
            </Link>
          )}
          {(gallery || captureReceipt.version === 1) && (
            <button
              type="button"
              className="toast-undo"
              onClick={() => {
                void undoCapture(captureReceipt)
                  .then(() => {
                    setCaptureReceipt((current) =>
                      current?.id === captureReceipt.id ? null : current,
                    );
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
            onClick={() => setCaptureReceipt(null)}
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
    originRequestId?: string,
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
  const rejectedRequestId = useRef<string | null>(null);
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
    if (gallery || saving || !captureSyncResult) return;
    const id = current.current.requestId;
    void Promise.resolve().then(() => {
      if (current.current.requestId !== id) return;
      if (captureSyncDisposition(captureSyncResult, id) === "rejected") {
        rejectedRequestId.current = id;
        setSaveError(
          "The Library rejected this draft. Edit the draft before saving again.",
        );
        return;
      }
      if (!captureAcknowledgement(captureSyncResult, id)) return;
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
          const sizeError = gallery ? null : captureSizeError(text, context);
          if (sizeError) {
            setSaveError(sizeError);
            return;
          }
          const submitted = current.current;
          const rejectedId = rejectedRequestId.current;
          if (rejectedId === submitted.requestId) {
            setSaveError(
              "The Library rejected this draft. Edit the draft before saving again.",
            );
            return;
          }
          setSaving(true);
          setSaveError(null);
          setReplayNotice(false);
          try {
            await onSave(
              submitted.text,
              submitted.context || undefined,
              submitted.requestId,
              submitted.kind,
              rejectedId ?? undefined,
            );
            if (rejectedId)
              await discardCaptureFromOutbox(rejectedId).catch(() => undefined);
            if (!gallery) clearQuickCaptureDraft(submitted.requestId);
            if (current.current.requestId === submitted.requestId) onClose();
          } catch (error) {
            if (
              error instanceof CaptureSaveError &&
              current.current.requestId === submitted.requestId
            ) {
              if (error.requestId !== submitted.requestId) {
                const draft = {
                  ...current.current,
                  requestId: error.requestId,
                };
                current.current = draft;
                setDraft(draft);
                if (!gallery)
                  setDraftStorageError(!writeQuickCaptureDraft(draft));
              }
              if (error.rejected) rejectedRequestId.current = error.requestId;
            }
            setSaveError(
              error instanceof CaptureSaveError && error.rejected
                ? error.message + " Edit the draft before saving again."
                : error instanceof Error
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
          {!gallery && (
            <Link
              className="button button-ghost"
              href="/capture?type=task"
              onNavigate={(event) => {
                // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- Load the cached Task shell as a document.
                event.preventDefault();
                window.location.assign("/capture?type=task");
              }}
            >
              New task
            </Link>
          )}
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
            {saveError}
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
function workspaceStatus(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
}

function librarySearchResults(
  rows: UnifiedSearchResponse["library"],
): SearchResult[] {
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind.toLowerCase() as Lowercase<LibraryContentKind>,
    label: row.title,
    tags: row.tags,
    meta: `Library · ${row.kind}${row.status === "archived" ? " · Archived" : ""}`,
    source: row.source,
    updatedAt: row.updatedAt,
  }));
}

function searchApiResults(payload: UnifiedSearchResponse): SearchResult[] {
  const library = librarySearchResults(payload.library);
  const projects = payload.projects.map((row) => ({
    id: row.id,
    kind: "project" as const,
    label: row.title,
    meta: `Project · ${workspaceStatus(row.status)}`,
  }));
  const tasks = (payload.tasks ?? []).map((row) => ({
    id: row.id,
    kind: "task" as const,
    label: row.title,
    meta: `Task · ${workspaceStatus(row.status)}`,
  }));
  const quests = payload.quests.map((row) => ({
    id: row.id,
    kind: "quest" as const,
    label: row.title,
    meta: `Quest · ${workspaceStatus(row.status)}`,
  }));
  return [...library, ...projects, ...tasks, ...quests];
}

function SearchResultRow({
  result,
  onNavigate,
  selected,
}: {
  result: SearchResult;
  selected?: boolean;
  onNavigate: (row: string, element: HTMLAnchorElement) => void;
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
        : result.kind === "task"
          ? "/tasks"
          : "/library";
  return (
    <Link
      href={`${prefix}/${encodeURIComponent(result.id)}`}
      className="search-result"
      aria-current={selected ? "true" : undefined}
      data-search-record={`${result.kind}-${result.id}`}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return;
        onNavigate(`${result.kind}-${result.id}`, event.currentTarget);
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
  restore,
}: {
  onClose: () => void;
  captures: Capture[];
  opener: HTMLElement | null;
  restore?: SearchReturn;
}) {
  const { showRecord, gallery } = useCamp();
  const fixtureData = useFixtureData();
  const [query, setQuery] = useState(restore?.query ?? "");
  const [searchScope, setSearchScope] = useState<"workspace" | "people">(
    "workspace",
  );
  const [filter, setFilter] = useState<SearchType>(restore?.filter ?? "all");
  const [tag, setTag] = useState(restore?.tag ?? "");
  const [includeArchived, setIncludeArchived] = useState(
    restore?.includeArchived ?? false,
  );
  const restoredWithFilters = Boolean(
    (restore?.filter && restore.filter !== "all") ||
    restore?.tag?.trim() ||
    restore?.includeArchived,
  );
  const [filtersOpen, setFiltersOpen] = useState(restoredWithFilters);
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
  const peopleOptionsController = useRef<AbortController | null>(null);
  const peopleSearchSequence = useRef(0);
  const scopeInput = useRef<HTMLInputElement>(null);
  const term = query.trim();
  const tagFilter = tag.trim();
  const workspaceOnly =
    filter === "project" || filter === "quest" || filter === "task";
  const activeFilterLabels = [
    filter !== "all"
      ? `Type: ${
          {
            note: "Notes",
            link: "Links",
            review: "Review items",
            project: "Projects",
            quest: "Quests",
            task: "Tasks",
          }[filter]
        }`
      : null,
    tagFilter ? `Tag: ${tagFilter}` : null,
    includeArchived ? "Include archived" : null,
  ].filter((label): label is string => Boolean(label));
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
  const restoreRow = useRef(restore);
  const [selectedRow, setSelectedRow] = useState(restore?.row);
  const [expanded, setExpanded] = useState<{ key: string; pages: number }>(
    () => ({
      key: searchKey,
      pages: restore?.pages ?? 0,
    }),
  );
  const [cardResults, setCardResults] = useState<{
    key: string;
    pages: number;
    rows: SearchResult[];
    nextCursor: string | null;
  } | null>(null);
  const [pageFailure, setPageFailure] = useState<string | null>(null);
  const cards = cardResults?.key === searchKey ? cardResults : null;
  const desiredPages = expanded.key === searchKey ? expanded.pages : 0;
  const pageFailed = pageFailure === searchKey;
  const loadingCards =
    searchScope === "workspace" &&
    desiredPages > (cards?.pages ?? 0) &&
    (!cards || cards.nextCursor !== null) &&
    !pageFailed;

  useEffect(() => {
    if (!loadingCards) return;
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (term) params.set("q", term);
    if (tagFilter) params.set("tag", tagFilter);
    if (filter !== "all") params.set("kind", filter);
    if (includeArchived) params.set("status", "all");
    if (cards?.nextCursor) params.set("cursor", cards.nextCursor);
    void fetch(`/api/library/cards?${params}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok)
          throw new Error("Library matches could not be loaded.");
        return (await response.json()) as LibraryCardPage;
      })
      .then((response) => {
        if (controller.signal.aborted) return;
        const previous = cards?.rows ?? [];
        const seen = new Set(previous.map((row) => row.id));
        setCardResults({
          key: searchKey,
          pages: (cards?.pages ?? 0) + 1,
          rows: previous.concat(
            librarySearchResults(response.items).filter(
              (row) => !seen.has(row.id),
            ),
          ),
          nextCursor: response.nextCursor,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setPageFailure(searchKey);
      });
    return () => controller.abort();
  }, [
    cards,
    filter,
    includeArchived,
    loadingCards,
    searchKey,
    tagFilter,
    term,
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
  useEffect(() => {
    if (!restoreRow.current || !page || loadingCards || pageFailed) return;
    const saved = restoreRow.current;
    restoreRow.current = undefined;
    const frame = window.requestAnimationFrame(() => {
      const dialog = scopeInput.current?.closest<HTMLElement>("dialog");
      const row = Array.from(
        dialog?.querySelectorAll<HTMLAnchorElement>("[data-search-record]") ??
          [],
      ).find((candidate) => candidate.dataset.searchRecord === saved.row);
      if (dialog) dialog.scrollTop = saved.scroll;
      const results = dialog?.querySelector(".search-results");
      if (results) results.scrollTop = saved.resultsScroll;
      row?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [loadingCards, page, pageFailed]);

  const closeSearch = useCallback(() => {
    if (!gallery) {
      saveSearchReturn(null);
      try {
        window.sessionStorage.removeItem(searchReturnKey);
      } catch {
        // Search remains usable when browser storage is blocked.
      }
    }
    onClose();
  }, [gallery, onClose]);

  const resetWorkspaceResults = () => {
    setResultPage(null);
    setCardResults(null);
    setPageFailure(null);
    setExpanded({ key: "", pages: 0 });
    restoreRow.current = undefined;
    setSelectedRow(undefined);
  };

  const openResult = (row: string, element: HTMLAnchorElement) => {
    const context = {
      query,
      sourcePath: window.location.pathname,
      filter,
      tag,
      includeArchived,
      pages: cards?.pages ?? 0,
      row,
      scroll: element.closest("dialog")?.scrollTop ?? 0,
      resultsScroll: element.closest(".search-results")?.scrollTop ?? 0,
    };
    saveSearchReturn(context);
    try {
      window.sessionStorage.setItem(searchReturnKey, JSON.stringify(context));
    } catch {
      // Browser Back can still restore the search from history.
    }
    onClose();
  };

  const groups = [
    {
      kind: "library",
      label: "Library",
      results:
        cards?.rows ??
        normalResults.filter(
          (result) =>
            result.kind !== "project" &&
            result.kind !== "quest" &&
            result.kind !== "task",
        ),
    },
    {
      kind: "project",
      label: "Projects",
      results: normalResults.filter((result) => result.kind === "project"),
    },
    {
      kind: "task",
      label: "Tasks",
      results: normalResults.filter((result) => result.kind === "task"),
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
          ? "Workspace search is temporarily unavailable."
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
      onClose={closeSearch}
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
                          onClose={closeSearch}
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
                    placeholder="Search Library, tasks, projects, quests…"
                    value={query}
                    onChange={(event) => {
                      if (event.target.value.trim() !== term)
                        resetWorkspaceResults();
                      setQuery(event.target.value);
                    }}
                  />
                </div>
                <Link
                  className="link-button search-source-link"
                  href={
                    term
                      ? `/library/vault?q=${encodeURIComponent(term)}`
                      : "/library/vault"
                  }
                  onClick={closeSearch}
                >
                  Search Obsidian originals
                </Link>
                <details
                  className="search-filters-disclosure"
                  open={filtersOpen}
                  onToggle={(event) => setFiltersOpen(event.currentTarget.open)}
                >
                  <summary>
                    Filters{" "}
                    <span aria-live="polite">
                      {activeFilterLabels.length
                        ? `${activeFilterLabels.length} active: ${activeFilterLabels.join(", ")}`
                        : "No filters applied"}
                    </span>
                  </summary>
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
                          resetWorkspaceResults();
                          setFilter(next);
                          if (
                            next === "project" ||
                            next === "quest" ||
                            next === "task"
                          ) {
                            setTag("");
                          }
                        }}
                      >
                        <option value="all">All</option>
                        <option value="note">Notes</option>
                        <option value="link">Links</option>
                        {!gallery && (
                          <option value="review">Review items</option>
                        )}
                        <option value="project">Projects</option>
                        <option value="quest">Quests</option>
                        {!gallery && <option value="task">Tasks</option>}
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
                            resetWorkspaceResults();
                          setTag(event.target.value);
                        }}
                      />
                    </label>
                    <label className="search-check">
                      <input
                        type="checkbox"
                        checked={includeArchived}
                        onChange={(event) => {
                          resetWorkspaceResults();
                          setIncludeArchived(event.target.checked);
                        }}
                      />{" "}
                      Include archived
                    </label>
                  </div>
                </details>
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
                              selected={
                                selectedRow === `${result.kind}-${result.id}`
                              }
                              onNavigate={openResult}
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
                  {loadingCards && (
                    <p className="form-note">Loading Library matches…</p>
                  )}
                  {pageFailed && (
                    <p role="alert">Library matches could not be loaded.</p>
                  )}
                  {(pageFailed ||
                    (cards ? cards.nextCursor : page?.limited)) && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={loadingCards}
                      onClick={() => {
                        if (pageFailed) setPageFailure(null);
                        else
                          setExpanded({
                            key: searchKey,
                            pages: (cards?.pages ?? 0) + 1,
                          });
                      }}
                    >
                      {pageFailed
                        ? "Retry Library matches"
                        : cards
                          ? "Load more Library matches"
                          : "All Library matches"}
                    </button>
                  )}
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
  ["/movement", "Movement"],
  ["/movement/review", "Movement / Review"],
  ["/collections", "Collections"],
  ["/quests/recurrence", "Quests / Recurrence"],
  ["/library/memories", "Library / Memories"],
  ["/library/vault", "Library / Originals"],
  ["/library/relations", "Library / Unresolved note links"],
]);

const detailSections = [
  ["/collections/", "Collections / Collection"],
  ["/runs/", "Runs / Run detail"],
  ["/quests/projects/", "Project"],
  ["/tasks/", "Task"],
  ["/quests/", "Quests / Quest"],
  ["/library/vault/", "Library / Original detail"],
  ["/library/relations/", "Library / Note relation"],
  ["/library/", "Library / Saved item"],
  ["/crew/", "Crew / Companion"],
] as const;

function LibraryBreadcrumb() {
  const searchParams = useSearchParams();
  return searchParams.get("view") === "people" ? "Library / People" : "Library";
}

export function AppChrome({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { openCapture, openSearch, openWorkshop } = useCamp();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const closeMore = useCallback(() => {
    setMoreOpen(false);
    moreTrigger.current?.focus();
  }, []);
  const activePath = pathname.startsWith("/tasks/") ? "/quests" : pathname;
  const section = navItems.find(({ href }) =>
    href === "/"
      ? pathname === "/"
      : activePath === href || activePath.startsWith(href + "/"),
  );
  const breadcrumb =
    utilitySections.get(pathname) ??
    detailSections.find(([prefix]) => pathname.startsWith(prefix))?.[1] ??
    section?.label ??
    "Hideout";
  const galleryRoute = pathname.startsWith("/fixtures");
  useSearchShortcut(openSearch, !galleryRoute);
  useEffect(() => {
    if (!moreOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMore();
    };
    const closeOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        !event.target.closest("[data-more-nav]")
      )
        setMoreOpen(false);
    };
    const closeForHistory = () => setMoreOpen(false);
    window.addEventListener("keydown", closeOnEscape);
    window.addEventListener("pointerdown", closeOutside);
    window.addEventListener("popstate", closeForHistory);
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("pointerdown", closeOutside);
      window.removeEventListener("popstate", closeForHistory);
    };
  }, [closeMore, moreOpen]);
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
            const active = section === item;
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
          <div className="more-desktop" data-more-nav>
            <button
              type="button"
              className="nav-link more-button"
              aria-expanded={moreOpen}
              aria-controls={moreOpen ? "more-desktop-destinations" : undefined}
              onClick={(event) => {
                moreTrigger.current = event.currentTarget;
                setMoreOpen((current) => !current);
              }}
            >
              <MoreHorizontal size={18} aria-hidden="true" />
              <span>More</span>
            </button>
            <MoreMenu
              id="more-desktop-destinations"
              open={moreOpen}
              onClose={closeMore}
              onSearch={openSearch}
              onWorkshop={openWorkshop}
            />
          </div>
          <button
            type="button"
            className="capture-button"
            onClick={openCapture}
          >
            <Plus size={17} />
            Capture
          </button>
        </div>
      </aside>
      <header className="topbar">
        <div className="crumb">
          <strong>
            {pathname === "/library" ? (
              <Suspense fallback="Library">
                <LibraryBreadcrumb />
              </Suspense>
            ) : (
              breadcrumb
            )}
          </strong>
        </div>
      </header>
      <main className="main-content">{children}</main>
      <nav className="bottom-nav" aria-label="Main navigation">
        {navItems.map((item) => {
          const active = section === item;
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
        <div className="more-mobile" data-more-nav>
          <button
            type="button"
            className="bottom-link"
            aria-expanded={moreOpen}
            aria-controls={moreOpen ? "more-mobile-destinations" : undefined}
            onClick={(event) => {
              moreTrigger.current = event.currentTarget;
              setMoreOpen((current) => !current);
            }}
          >
            <MoreHorizontal size={18} aria-hidden="true" />
            <span>More</span>
          </button>
          <MoreMenu
            id="more-mobile-destinations"
            open={moreOpen}
            onClose={closeMore}
            onSearch={openSearch}
            onWorkshop={openWorkshop}
          />
        </div>
      </nav>
    </div>
  );
}

function MoreMenu({
  id,
  open,
  onClose,
  onSearch,
  onWorkshop,
}: {
  id: string;
  open: boolean;
  onClose: () => void;
  onSearch: () => void;
  onWorkshop: () => void;
}) {
  if (!open) return null;
  return (
    <div
      id={id}
      className="more-panel"
      role="group"
      aria-label="More destinations"
    >
      <Link href="/movement/review" onClick={onClose}>
        Review
      </Link>
      <button
        type="button"
        onClick={() => {
          onClose();
          onSearch();
        }}
      >
        Search
      </button>
      <button
        type="button"
        onClick={() => {
          onClose();
          onWorkshop();
        }}
      >
        Workshop
      </button>
    </div>
  );
}
