"use client";

import {
  BookOpen,
  Check,
  Home,
  Library as LibraryIcon,
  MoreHorizontal,
  Plus,
  Sparkles,
  StickyNote,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import type { LibraryContentKind } from "../lib/library-kinds";
import {
  createContext,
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
import { Dialog } from "./camp-dialog";
import { QuickCapture } from "./quick-capture";
import {
  createCaptureRequestId,
  type CaptureLibraryItem,
  type CaptureOutboxSyncResult,
} from "../lib/capture-outbox";
import { useCaptureSync } from "./use-capture-sync";
import { notifyLibraryCardsChanged } from "../lib/library-cards";
import { tasksWorkspaceTitleId } from "../lib/task-workspace-nav";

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
  persistCapture: (text: string, context?: string) => Capture;
  openCapture: () => void;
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

type CaptureOverlay = {
  type: "capture";
  historyId?: string;
};

type Overlay =
  | CaptureOverlay
  | { type: "workshop"; agentId?: string; agentName?: string }
  | { type: "record"; kind: RecordKind; id: string };

function pushCaptureOverlay(): CaptureOverlay {
  const historyId = createCaptureRequestId();
  window.history.pushState({ momentumCapture: historyId }, "");
  return { type: "capture", historyId };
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
    const restoreOverlay = () => {
      const state = window.history.state;
      const id: unknown = state?.momentumCapture;
      const next = nextOverlayAfterBack.current;
      nextOverlayAfterBack.current = null;
      captureBackPending.current = false;
      const url = new URL(window.location.href);
      if (url.pathname === "/" || url.pathname === "/offline") {
        const capture = url.searchParams.get("capture");
        if (capture === "1" || capture === "task" || capture === "review") {
          url.searchParams.delete("capture");
          window.history.replaceState(state, "", url);
          setOverlay(pushCaptureOverlay());
          return;
        }
      }
      if (typeof id === "string") {
        setOverlay((current) =>
          current?.type === "capture" && current.historyId === id
            ? current
            : {
                type: "capture",
                historyId: id,
              },
        );
        return;
      }
      setOverlay(
        (current) => next ?? (current?.type === "capture" ? null : current),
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
  const {
    result: captureSyncResult,
    sync: syncQueuedCaptures,
    replay,
    drain,
  } = useCaptureSync(!galleryRoute, refreshCaptures, pathname !== "/share");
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
        setOverlay(pushCaptureOverlay());
        return;
      }
      setOverlay(next);
    },
    [galleryRoute, leaveCapture, overlay],
  );

  const value = useMemo<CampContextValue>(
    () => ({
      captures,
      gallery: galleryRoute,
      refreshCaptures,
      captureSyncResult,
      syncQueuedCaptures,
      persistCapture: (text, context) => {
        const capture = { id: `capture-${Date.now()}`, text, context };
        setCaptures((items) => [capture, ...items]);
        return capture;
      },
      openCapture: () => openOverlay({ type: "capture" }),
      showRecord: (kind, id) => openOverlay({ type: "record", kind, id }),
      openWorkshop: () => openOverlay({ type: "workshop" }),
      openCompanionWorkshop: (agentId, agentName) =>
        openOverlay({ type: "workshop", agentId, agentName }),
      undoCapture: async (capture) => {
        setCaptures((items) => items.filter((item) => item.id !== capture.id));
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
      {!galleryRoute && (
        <QuickCapture
          open={overlay?.type === "capture"}
          opener={opener}
          onClose={closeOverlay}
          replay={replay}
          librarySync={captureSyncResult}
          syncQueued={drain}
        />
      )}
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
  const [undoError, setUndoError] = useState(false);
  const [captureReceipt, setCaptureReceipt] = useState<Capture | null>(null);
  if (!overlay && !captureReceipt) return null;
  return (
    <>
      {gallery && overlay?.type === "capture" && (
        <DemoCaptureDialog
          opener={opener}
          onClose={onClose}
          offlineDemo={offlineDemo}
          reconnected={offlineReconnected}
          onReconnect={reconnectOffline}
          onSave={(text, context) => {
            setUndoError(false);
            setCaptureReceipt(persistCapture(text, context));
          }}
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
      {captureReceipt && (
        <div className="toast" role="status">
          {undoError ? (
            <span role="alert">Could not undo. Try again.</span>
          ) : (
            <span>Added to demo Library. Clears on reload.</span>
          )}
          <button
            type="button"
            className="toast-undo"
            onClick={() => {
              void undoCapture(captureReceipt)
                .then(() =>
                  setCaptureReceipt((current) =>
                    current?.id === captureReceipt.id ? null : current,
                  ),
                )
                .catch(() => setUndoError(true));
            }}
          >
            Undo
          </button>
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

export { Dialog } from "./camp-dialog";

function DemoCaptureDialog({
  onClose,
  onSave,
  opener,
  offlineDemo,
  reconnected,
  onReconnect,
}: {
  onClose: () => void;
  onSave: (text: string, context?: string) => void;
  opener: HTMLElement | null;
  offlineDemo: boolean;
  reconnected: boolean;
  onReconnect: () => void;
}) {
  const [text, setText] = useState("");
  const [context, setContext] = useState("");
  const [more, setMore] = useState(false);
  const [offlineError, setOfflineError] = useState(false);
  return (
    <Dialog
      title="Quick capture"
      opener={opener}
      onClose={onClose}
      initialFocus="#capture-input"
    >
      <form
        className="capture-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!text.trim()) return;
          if (offlineDemo && !reconnected) {
            setOfflineError(true);
            return;
          }
          onSave(text, context || undefined);
          onClose();
        }}
      >
        <label htmlFor="capture-input">What did you find?</label>
        <textarea
          id="capture-input"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="A thought, link, task, or something to remember…"
          required
        />
        <button
          type="button"
          className="optional-toggle"
          aria-expanded={more}
          onClick={() => setMore(!more)}
        >
          <Sparkles size={15} /> {more ? "Hide Details" : "Details"}
        </button>
        {more && (
          <>
            <label htmlFor="capture-context" className="muted">
              Why it matters
            </label>
            <input
              id="capture-context"
              value={context}
              onChange={(event) => setContext(event.target.value)}
              placeholder="A note for future you…"
            />
            {(text || context) && (
              <button
                type="button"
                className="button button-ghost"
                onClick={() => {
                  setText("");
                  setContext("");
                }}
              >
                Discard draft
              </button>
            )}
          </>
        )}
        <div className="dialog-actions capture-dialog-actions">
          <button
            className="button button-primary"
            type="submit"
            disabled={!text.trim()}
          >
            <Check size={16} />{" "}
            {offlineError && reconnected ? "Retry save" : "Save"}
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
        <p className="form-note">
          Demo capture · changes are local to this walkthrough.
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

function NavIcon({ name }: { name: string }) {
  const props = { size: 18, strokeWidth: 1.8, "aria-hidden": true as const };
  if (name === "quests") return <BookOpen {...props} />;
  if (name === "scratch") return <StickyNote {...props} />;
  if (name === "library") return <LibraryIcon {...props} />;
  return <Home {...props} />;
}

const navItems = [
  { href: "/", label: "Hideout", icon: "home" },
  { href: "/tasks", label: "Tasks", icon: "quests" },
  { href: "/scratch", label: "Scratch", icon: "scratch" },
  { href: "/library", label: "Library", icon: "library" },
];

const utilitySections = new Map([
  ["/settings", "Settings"],
  ["/crew", "Crew"],
  ["/prompts", "Crew / Prompts"],
  ["/share", "Capture"],
  ["/runs", "Runs"],
  ["/movement", "Movement"],
  ["/movement/review", "Movement / Review"],
  ["/collections", "Collections"],
  ["/quests/recurrence", "Tasks / Recurrence"],
  ["/library/memories", "Library / Memories"],
  ["/library/relations", "Library / Unresolved note links"],
]);

const detailSections = [
  ["/collections/", "Collections / Collection"],
  ["/runs/", "Runs / Run detail"],
  ["/quests/projects/", "Project"],
  ["/tasks/", "Task"],
  ["/quests/areas/", "Project area"],
  ["/quests/", "Quest"],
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
  const { openCapture, openWorkshop } = useCamp();
  const [moreOpen, setMoreOpen] = useState(false);
  const [navigationCounts, setNavigationCounts] = useState<NavigationCounts>(
    {},
  );
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const closeMore = useCallback(() => {
    setMoreOpen(false);
    moreTrigger.current?.focus();
  }, []);
  const activePath = pathname.startsWith("/quests/") ? "/tasks" : pathname;
  const crewActive =
    pathname === "/crew" ||
    pathname.startsWith("/crew/") ||
    pathname === "/prompts";
  const reviewActive = pathname === "/movement/review";
  const runsActive = pathname === "/runs" || pathname.startsWith("/runs/");
  const settingsActive = pathname === "/settings";
  const moreActive = crewActive || reviewActive || runsActive || settingsActive;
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
  useEffect(() => {
    if (!moreOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMore();
    };
    const closeOutside = (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        !event.target.closest("[data-more-nav]")
      )
        setMoreOpen(false);
    };
    const closeForHistory = () => setMoreOpen(false);
    window.addEventListener("keydown", closeOnEscape);
    window.addEventListener("click", closeOutside);
    window.addEventListener("popstate", closeForHistory);
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("click", closeOutside);
      window.removeEventListener("popstate", closeForHistory);
    };
  }, [closeMore, moreOpen]);
  useEffect(() => {
    if (!moreOpen) return;
    const request = new AbortController();
    void fetch("/api/navigation-counts", {
      signal: request.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (response.ok) {
          const counts: NavigationCounts = await response.json();
          if (!request.signal.aborted) setNavigationCounts(counts);
        }
      })
      .catch(() => {
        // The menu remains usable if optional workspace counts are unavailable.
      });
    return () => request.abort();
  }, [moreOpen]);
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
              className={`nav-link more-button${moreActive ? " active" : ""}`}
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
              crewActive={crewActive}
              reviewActive={reviewActive}
              runsActive={runsActive}
              counts={navigationCounts}
              open={moreOpen}
              onClose={closeMore}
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
          {pathname === "/tasks" ? (
            <h1 id={tasksWorkspaceTitleId} tabIndex={-1}>
              Tasks
            </h1>
          ) : pathname === "/" || pathname === "/scratch" ? (
            <h1>{breadcrumb}</h1>
          ) : (
            <strong>
              {pathname === "/library" ? (
                <Suspense fallback="Library">
                  <LibraryBreadcrumb />
                </Suspense>
              ) : (
                breadcrumb
              )}
            </strong>
          )}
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
            className={`bottom-link${moreActive ? " active" : ""}`}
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
            crewActive={crewActive}
            reviewActive={reviewActive}
            runsActive={runsActive}
            counts={navigationCounts}
            open={moreOpen}
            onClose={closeMore}
            onWorkshop={openWorkshop}
          />
        </div>
      </nav>
    </div>
  );
}

type NavigationCounts = { pendingReview?: number; runsAwaitingReview?: number };

function NavigationCount({ count, label }: { count?: number; label: string }) {
  if (!count) return null;
  return (
    <>
      <span className="more-count" aria-hidden="true">
        {count}
      </span>
      <span className="sr-only">
        {count} {label}
      </span>
    </>
  );
}

function MoreMenu({
  id,
  crewActive,
  reviewActive,
  runsActive,
  counts,
  open,
  onClose,
  onWorkshop,
}: {
  id: string;
  crewActive: boolean;
  reviewActive: boolean;
  runsActive: boolean;
  counts: NavigationCounts;
  open: boolean;
  onClose: () => void;
  onWorkshop: () => void;
}) {
  return open ? (
    <Destinations
      id={id}
      counts={counts}
      crewActive={crewActive}
      reviewActive={reviewActive}
      runsActive={runsActive}
      onClose={onClose}
      onWorkshop={onWorkshop}
    />
  ) : null;
}

const destinations = [
  ["Find and capture", "Scratch", "/scratch", "inbox captures"],
  ["Crew and review", "Crew", "/crew", "agents companions"],
  ["Crew and review", "Workshop", "workshop", "permissions capabilities"],
  ["Crew and review", "Runs", "/runs", "agent drafts history"],
  ["Crew and review", "Review queue", "/movement/review", "imported records"],
  ["Plan and focus", "Weekly closeout", "/weekly-closeout", "carry over"],
  ["Plan and focus", "Work session", "/work-session", "focus timer"],
  ["Review and share", "Activity", "/activity", "ledger history"],
  ["Review and share", "Project handoff", "/handoff", "packet"],
  ["Review and share", "Source impact", "/source-impact", "evidence"],
  ["Review and share", "Assignment outcomes", "/outcomes", "scorecard"],
  ["Review and share", "Review digest", "/review-digest", "waiting"],
  ["Workspace", "Settings", "/settings", "backups sync preferences"],
] as const;
function Destinations({
  id,
  counts,
  crewActive,
  reviewActive,
  runsActive,
  onClose,
  onWorkshop,
}: Omit<Parameters<typeof MoreMenu>[0], "open">) {
  const [pinned, setPinned] = useState(() => {
    try {
      return window.localStorage.getItem("momentum.more.pinned") || "";
    } catch {
      return "";
    }
  });
  function pin(value: string) {
    setPinned(value);
    try {
      if (value) window.localStorage.setItem("momentum.more.pinned", value);
      else window.localStorage.removeItem("momentum.more.pinned");
    } catch {}
  }
  const groups = [
    ...new Set(
      destinations.map((entry) => (entry[2] === pinned ? "Pinned" : entry[0])),
    ),
  ].sort((a, b) => Number(b === "Pinned") - Number(a === "Pinned"));
  return (
    <div
      id={id}
      className="more-panel"
      role="group"
      aria-label="More destinations"
    >
      {groups.map((group) => (
        <section aria-label={group} key={group}>
          <h3>{group}</h3>
          {destinations
            .filter(
              (entry) => (entry[2] === pinned ? "Pinned" : entry[0]) === group,
            )
            .map(([, label, href]) => {
              const count =
                href === "/runs" ? (
                  <NavigationCount
                    count={counts.runsAwaitingReview}
                    label="agent drafts to review"
                  />
                ) : href === "/movement/review" ? (
                  <NavigationCount
                    count={counts.pendingReview}
                    label="imported records to review"
                  />
                ) : null;
              const active =
                (href === "/crew" && crewActive) ||
                (href === "/runs" && runsActive) ||
                (href === "/movement/review" && reviewActive);
              return (
                <div className="more-destination" key={href}>
                  {href === "workshop" ? (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onWorkshop();
                      }}
                    >
                      {label}
                    </button>
                  ) : (
                    <Link
                      href={href}
                      onClick={onClose}
                      aria-current={active ? "page" : undefined}
                    >
                      {label}
                      {count}
                    </Link>
                  )}
                  <button
                    type="button"
                    aria-label={(pinned === href ? "Unpin " : "Pin ") + label}
                    aria-pressed={pinned === href}
                    onClick={() => pin(pinned === href ? "" : href)}
                  >
                    {pinned === href ? "★" : "☆"}
                  </button>
                </div>
              );
            })}
        </section>
      ))}
    </div>
  );
}
