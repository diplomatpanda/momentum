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
  StickyNote,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useFixtureData } from "./fixture-data";
import type { FixtureData } from "../lib/gallery-data";
import type { UnifiedSearchResponse, SearchType } from "../lib/search";
import { literalSearchMatch } from "../lib/search-excerpt";
import type { LibraryCardPage } from "../lib/library-cards";
import type { LibraryContentKind } from "../lib/library-kinds";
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
  persistCapture: (text: string, context?: string) => Capture;
  openCapture: () => void;
  openSearch: (scope?: { projectId: string; projectName: string }) => void;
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

type CaptureOverlay = {
  type: "capture";
  historyId?: string;
};

type Overlay =
  | CaptureOverlay
  | {
      type: "search";
      restore?: SearchReturn;
      projectScope?: { id: string; name: string };
    }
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
  projectScope?: { id: string; name: string };
};

const searchReturnKey = "momentumSearchReturn";

function pushCaptureOverlay(): CaptureOverlay {
  const historyId = createCaptureRequestId();
  window.history.pushState({ momentumCapture: historyId }, "");
  return { type: "capture", historyId };
}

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
            ? {
                type: "search",
                restore: returnedToSource,
                projectScope: returnedToSource.projectScope,
              }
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
      if (
        next.type === "search" &&
        !next.restore &&
        !galleryRoute &&
        pathname === "/library"
      ) {
        try {
          const saved = window.sessionStorage.getItem(searchReturnKey);
          if (saved) {
            const restored = JSON.parse(saved) as SearchReturn;
            next = {
              type: "search",
              restore: restored,
              projectScope: restored.projectScope,
            };
          }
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
        setOverlay(pushCaptureOverlay());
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
      persistCapture: (text, context) => {
        const capture = { id: `capture-${Date.now()}`, text, context };
        setCaptures((items) => [capture, ...items]);
        return capture;
      },
      openCapture: () => openOverlay({ type: "capture" }),
      openSearch: (scope) =>
        openOverlay({
          type: "search",
          projectScope: scope
            ? { id: scope.projectId, name: scope.projectName }
            : undefined,
        }),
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
      {overlay?.type === "search" && (
        <SearchDialog
          opener={opener}
          onClose={onClose}
          captures={captures}
          restore={overlay.restore}
          projectScope={overlay.projectScope}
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

type SearchKind = Exclude<SearchType, "all">;
type SearchResult = {
  id: string;
  kind: SearchKind;
  label: string;
  meta: string;
  source?: string;
  updatedAt?: string;
  tags?: string[];
  searchSnippet?: string;
  parentPath?: string;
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
    searchSnippet: row.searchSnippet,
  }));
}

function searchApiResults(payload: UnifiedSearchResponse): SearchResult[] {
  const library = librarySearchResults(payload.library);
  const projects = payload.projects.map((row) => ({
    id: row.id,
    kind: "project" as const,
    label: row.title,
    meta: `Project · ${workspaceStatus(row.status)}`,
    searchSnippet: row.searchSnippet,
    parentPath: row.parentPath,
  }));
  const tasks = (payload.tasks ?? []).map((row) => ({
    id: row.id,
    kind: "task" as const,
    label: row.title,
    meta: `Task · ${workspaceStatus(row.status)}`,
    searchSnippet: row.searchSnippet,
    parentPath: row.parentPath,
  }));
  const quests = payload.quests.map((row) => ({
    id: row.id,
    kind: "quest" as const,
    label: row.title,
    meta: `Quest · ${workspaceStatus(row.status)}`,
    searchSnippet: row.searchSnippet,
    parentPath: row.parentPath,
  }));
  return [...library, ...projects, ...tasks, ...quests];
}

function HighlightedSearchText({
  text,
  query,
}: {
  text: string;
  query: string;
}) {
  const match = query ? literalSearchMatch(query).exec(text) : null;
  if (!match) return text;
  return (
    <>
      {text.slice(0, match.index)}
      <mark>{match[0]}</mark>
      {text.slice(match.index + match[0].length)}
    </>
  );
}

function SearchResultRow({
  result,
  query,
  onNavigate,
  selected,
}: {
  result: SearchResult;
  query: string;
  selected?: boolean;
  onNavigate: (row: string, element: HTMLAnchorElement) => void;
}) {
  const [showContext, setShowContext] = useState(false);
  const content = (
    <>
      <span>
        <b>
          <HighlightedSearchText text={result.label} query={query} />
        </b>
        <small>
          {result.meta}
          {result.updatedAt &&
            " · " + new Date(result.updatedAt).toLocaleDateString()}
        </small>
        {result.source && result.source !== result.label && (
          <small>
            <HighlightedSearchText text={result.source} query={query} />
          </small>
        )}
        {result.searchSnippet &&
          !literalSearchMatch(query).test(result.label) && (
            <small className="search-result-excerpt">
              <HighlightedSearchText
                text={result.searchSnippet}
                query={query}
              />
            </small>
          )}
        {result.parentPath && (
          <small className="search-result-path">
            Path: {result.parentPath}
          </small>
        )}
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
    <div className="search-result-wrap">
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
      {result.searchSnippet &&
        !literalSearchMatch(query).test(result.label) && (
          <div className="search-result-context">
            <button
              type="button"
              className="link-button"
              aria-expanded={showContext}
              onClick={() => setShowContext((value) => !value)}
            >
              {showContext ? "Hide context" : "Show context"}
            </button>
            {showContext && (
              <small className="search-result-excerpt">
                <HighlightedSearchText
                  text={result.searchSnippet}
                  query={query}
                />
              </small>
            )}
          </div>
        )}
    </div>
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
  query,
  includeContacts,
  onClose,
}: {
  result: PeopleSearchResult;
  query: string;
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
        <b>
          <HighlightedSearchText text={result.displayName} query={query} />
        </b>
        {result.organization && (
          <small>
            <HighlightedSearchText text={result.organization} query={query} />
          </small>
        )}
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
  projectScope,
}: {
  onClose: () => void;
  captures: Capture[];
  opener: HTMLElement | null;
  restore?: SearchReturn;
  projectScope?: { id: string; name: string };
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
  const activeFilters = [
    filter !== "all"
      ? {
          key: "type",
          label: `Type: ${
            {
              note: "Notes",
              link: "Links",
              review: "Review items",
              project: "Projects",
              quest: "Quests",
              task: "Tasks",
            }[filter]
          }`,
          clear: () => setFilter("all"),
        }
      : null,
    tagFilter
      ? { key: "tag", label: `Tag: ${tagFilter}`, clear: () => setTag("") }
      : null,
    includeArchived
      ? {
          key: "archived",
          label: "Include archived",
          clear: () => setIncludeArchived(false),
        }
      : null,
  ].filter((entry) => entry !== null);
  const hasCriteria = Boolean(
    term || tagFilter || (!gallery && filter === "review"),
  );
  const searchKey = JSON.stringify([
    searchScope,
    term,
    filter,
    tagFilter,
    includeArchived,
    projectScope?.id,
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
    !projectScope &&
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
      if (projectScope?.id) params.set("projectId", projectScope.id);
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
    projectScope?.id,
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
      projectScope,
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
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!event.altKey || !/^[1-4]$/.test(event.key)) return;
      const group = groups[Number(event.key) - 1];
      if (!group) return;
      event.preventDefault();
      const dialog = scopeInput.current?.closest("dialog");
      const first = dialog?.querySelector<HTMLAnchorElement>(
        `[data-search-record^="${group.kind}-"]`,
      );
      if (!first) return;
      setSelectedRow(first.dataset.searchRecord);
      first.focus();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [groups]);
  const searchError =
    page?.error ??
    (page?.libraryUnavailable && page.workspaceUnavailable
      ? "Search is temporarily unavailable."
      : null);
  const retrySearch = () => setRetry((value) => value + 1);
  const unavailableGroups = [
    page?.libraryUnavailable ? "Library" : null,
    page?.workspaceUnavailable ? "Workspace" : null,
  ].filter((value): value is string => Boolean(value));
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
      <div
        className="search-form"
        onKeyDown={(event) => {
          if (
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.nativeEvent.isComposing ||
            (event.key !== "ArrowDown" && event.key !== "ArrowUp")
          )
            return;
          const current = event.target;
          if (!(current instanceof HTMLElement)) return;
          const input = scopeInput.current;
          const rows = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>(
              ".search-results .search-result",
            ),
          );
          const index = rows.indexOf(current);
          if (current !== input && index < 0) return;
          const next =
            current === input
              ? event.key === "ArrowDown"
                ? rows.at(0)
                : rows.at(-1)
              : event.key === "ArrowDown"
                ? rows[index + 1]
                : (rows[index - 1] ?? input);
          if (next) {
            event.preventDefault();
            next.focus();
          }
        }}
      >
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
                          query={peopleQuery.trim()}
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
                {projectScope && (
                  <p className="search-scope-note" role="status">
                    Searching within project:{" "}
                    <strong>{projectScope.name}</strong>
                  </p>
                )}
                <p className="search-keyboard-hint">
                  Alt+1–4 jumps to Library, Projects, Tasks, or Quests.
                </p>
                <details
                  className="search-filters-disclosure"
                  open={filtersOpen}
                  onToggle={(event) => setFiltersOpen(event.currentTarget.open)}
                >
                  <summary>
                    Filters{" "}
                    <span aria-live="polite">
                      {activeFilters.length
                        ? `${activeFilters.length} active: ${activeFilters.map(({ label }) => label).join(", ")}`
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
                {activeFilters.length > 0 && (
                  <div
                    className="search-filter-chips"
                    role="group"
                    aria-label="Active search filters"
                  >
                    {activeFilters.map(({ key, label, clear }) => (
                      <button
                        className="secondary-button"
                        key={key}
                        type="button"
                        aria-label={`Remove filter ${label}`}
                        onClick={() => {
                          resetWorkspaceResults();
                          clear();
                          scopeInput.current?.focus();
                        }}
                      >
                        {label} <X size={14} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                )}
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
                  {unavailableGroups.map((label) => (
                    <section
                      className="search-group search-group-unavailable"
                      key={`${label}-unavailable`}
                    >
                      <h3>{label}</h3>
                      <p role="status">{label} results could not be loaded.</p>
                      <button
                        type="button"
                        className="button button-ghost"
                        onClick={retrySearch}
                      >
                        Retry {label}
                      </button>
                    </section>
                  ))}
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
                              query={term}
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
  const { openCapture, openSearch, openWorkshop } = useCamp();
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
  const moreActive = crewActive || reviewActive || runsActive;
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
              mobile={false}
              crewActive={crewActive}
              reviewActive={reviewActive}
              runsActive={runsActive}
              counts={navigationCounts}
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
            mobile
            crewActive={crewActive}
            reviewActive={reviewActive}
            runsActive={runsActive}
            counts={navigationCounts}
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
  mobile,
  crewActive,
  reviewActive,
  runsActive,
  counts,
  open,
  onClose,
  onSearch,
  onWorkshop,
}: {
  id: string;
  mobile?: boolean;
  crewActive: boolean;
  reviewActive: boolean;
  runsActive: boolean;
  counts: NavigationCounts;
  open: boolean;
  onClose: () => void;
  onSearch: () => void;
  onWorkshop: () => void;
}) {
  return open ? (
    <Destinations
      id={id}
      mobile={mobile}
      counts={counts}
      crewActive={crewActive}
      reviewActive={reviewActive}
      runsActive={runsActive}
      onClose={onClose}
      onSearch={onSearch}
      onWorkshop={onWorkshop}
    />
  ) : null;
}

const destinations = [
  ["Find and capture", "Search", "search", "find"],
  ["Find and capture", "Scratch", "/scratch", "inbox captures"],
  ["Find and capture", "Offline copies", "/offline", "pins downloads"],
  ["Crew and review", "Crew", "/crew", "agents companions"],
  ["Crew and review", "Workshop", "workshop", "permissions capabilities"],
  ["Crew and review", "Runs", "/runs", "agent drafts history"],
  ["Crew and review", "Review queue", "/movement/review", "imported records"],
  ["Plan and focus", "Weekly closeout", "/weekly-closeout", "carry over"],
  ["Plan and focus", "Work session", "/work-session", "focus timer"],
  ["Plan and focus", "Getting started", "/getting-started", "onboarding"],
  ["Review and share", "Activity", "/activity", "ledger history"],
  ["Review and share", "Project handoff", "/handoff", "packet"],
  ["Review and share", "Source impact", "/source-impact", "evidence"],
  ["Review and share", "Assignment outcomes", "/outcomes", "scorecard"],
  ["Review and share", "Review digest", "/review-digest", "waiting"],
  ["Workspace", "Recovery", "/recovery", "backup restore"],
  ["Workspace", "Presentation", "/presentation", "private sharing"],
] as const;
function Destinations({
  id,
  counts,
  crewActive,
  reviewActive,
  runsActive,
  onClose,
  onSearch,
  onWorkshop,
}: Omit<Parameters<typeof MoreMenu>[0], "open">) {
  const [term, setTerm] = useState("");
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
  const filtered = destinations.filter((entry) =>
    entry.join(" ").toLowerCase().includes(term.trim().toLowerCase()),
  );
  const groups = [
    ...new Set(
      filtered.map((entry) => (entry[2] === pinned ? "Pinned" : entry[0])),
    ),
  ].sort((a, b) => Number(b === "Pinned") - Number(a === "Pinned"));
  return (
    <div
      id={id}
      className="more-panel"
      role="group"
      aria-label="More destinations"
    >
      <input
        type="search"
        aria-label="Find a destination"
        placeholder="Find a destination"
        value={term}
        onChange={(event) => setTerm(event.target.value)}
      />
      {groups.map((group) => (
        <section aria-label={group} key={group}>
          <h3>{group}</h3>
          {filtered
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
                  {href === "search" || href === "workshop" ? (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        (href === "search" ? onSearch : onWorkshop)();
                      }}
                    >
                      {label}
                    </button>
                  ) : href === "/offline" ? (
                    <a href={href} onClick={onClose}>
                      {label}
                    </a>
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
      {!filtered.length && <p>No matching destinations.</p>}
    </div>
  );
}
