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
import { usePathname } from "next/navigation";
import { useFixtureData } from "./fixture-data";
import type { FixtureData } from "../lib/gallery-data";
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

export type Capture = { id: string; text: string; context?: string };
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

type CampContextValue = {
  captures: Capture[];
  openCapture: () => void;
  openSearch: () => void;
  showRecord: (kind: RecordKind, id: string) => void;
  openWorkshop: () => void;
  addCapture: (text: string, context?: string, id?: string) => void;
  undoCapture: (id: string) => void;
  closeOverlay: () => void;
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
  | { type: "capture" }
  | { type: "search" }
  | { type: "workshop" }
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
  const [offlineReconnected, setOfflineReconnected] = useState(!offlineDemo);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const openOverlay = useCallback(
    (next: Overlay) => {
      if (!overlay)
        setOpener(
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null,
        );
      setOverlay(next);
    },
    [overlay],
  );

  const value = useMemo<CampContextValue>(
    () => ({
      captures,
      openCapture: () => openOverlay({ type: "capture" }),
      openSearch: () => openOverlay({ type: "search" }),
      showRecord: (kind, id) => openOverlay({ type: "record", kind, id }),
      openWorkshop: () => openOverlay({ type: "workshop" }),
      addCapture: (text, context, id = `capture-${Date.now()}`) => {
        setCaptures((items) => [{ id, text, context }, ...items]);
      },
      undoCapture: (id) =>
        setCaptures((items) => items.filter((item) => item.id !== id)),
      closeOverlay: () => setOverlay(null),
      offlineReconnected,
      reconnectOffline: () => setOfflineReconnected(true),
    }),
    [captures, offlineReconnected, openOverlay],
  );

  return (
    <CampContext.Provider value={value}>
      {children}
      {!(workspaceOnly && galleryRoute) && (
        <OverlayLayer
          overlay={overlay}
          onClose={() => setOverlay(null)}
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
    addCapture,
    undoCapture,
    offlineReconnected,
    reconnectOffline,
  } = useCamp();
  const [toast, setToast] = useState(false);
  const [lastCapture, setLastCapture] = useState<Capture | null>(null);
  if (!overlay && !toast) return null;
  return (
    <>
      {overlay?.type === "capture" && (
        <CaptureDialog
          opener={opener}
          onClose={onClose}
          offlineDemo={offlineDemo}
          reconnected={offlineReconnected}
          onReconnect={reconnectOffline}
          onSave={(text, context) => {
            const capture = { id: `capture-${Date.now()}`, text, context };
            addCapture(text, context, capture.id);
            setLastCapture(capture);
            setToast(true);
            onClose();
          }}
        />
      )}
      {overlay?.type === "search" && (
        <SearchDialog opener={opener} onClose={onClose} captures={captures} />
      )}
      {overlay?.type === "workshop" && (
        <Dialog title="Workshop" opener={opener} onClose={onClose}>
          <WorkshopContent blockedTool={blockedTool} />
        </Dialog>
      )}
      {overlay?.type === "record" && (
        <Dialog title="Details" opener={opener} onClose={onClose} wide>
          {overlay.kind === "item" &&
          captures.some((capture) => capture.id === overlay.id) ? (
            <CaptureRecord
              capture={captures.find((capture) => capture.id === overlay.id)!}
            />
          ) : (
            <RecordContent kind={overlay.kind} id={overlay.id} />
          )}
        </Dialog>
      )}
      {toast && lastCapture && (
        <div className="toast" role="status">
          <Check size={16} aria-hidden="true" />
          <span>Added to demo Library. Clears on reload.</span>
          <button
            type="button"
            className="toast-undo"
            onClick={() => {
              // Capture state is intentionally ephemeral in M0. Undo removes the newest item.
              undoCapture(lastCapture.id);
              setToast(false);
            }}
          >
            Undo
          </button>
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
    const onCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    const onTab = (event: KeyboardEvent) => {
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
    dialog.addEventListener("keydown", onTab);
    return () => {
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("keydown", onTab);
      if (dialog.open) dialog.close();
      opener?.focus();
    };
  }, [initialFocus, onClose, opener]);
  return ref;
}

function Dialog({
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

function CaptureDialog({
  onClose,
  onSave,
  opener,
  offlineDemo = false,
  reconnected = true,
  onReconnect,
}: {
  onClose: () => void;
  onSave: (text: string, context?: string) => void;
  opener: HTMLElement | null;
  offlineDemo?: boolean;
  reconnected?: boolean;
  onReconnect?: () => void;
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
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (!text.trim()) return;
          if (offlineDemo && !reconnected) {
            setOfflineError(true);
            return;
          }
          onSave(text, context || undefined);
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
          <Sparkles size={15} />{" "}
          {more ? "Hide optional details" : "Add context (optional)"}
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
          </>
        )}
        <div className="dialog-actions">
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
          {offlineDemo
            ? "Demo capture · changes are local to this walkthrough."
            : "No category required. Saved to the demo library for this session only."}
        </p>
      </form>
    </Dialog>
  );
}

function CaptureRecord({ capture }: { capture: Capture }) {
  return (
    <div className="capture-record">
      <span className="eyebrow">Captured this session</span>
      <h2>Saved thought</h2>
      <p className="capture-raw">{capture.text}</p>
      {capture.context && (
        <>
          <h3>Context</h3>
          <p>{capture.context}</p>
        </>
      )}
      <div className="demo-callout">
        Demo fixture · this item clears when the page reloads.
      </div>
    </div>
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
  const { showRecord } = useCamp();
  const fixtureData = useFixtureData();
  const [query, setQuery] = useState("");
  const results = [
    ...searchFixturesFor(fixtureData),
    ...captures.map((capture) => ({
      id: capture.id,
      kind: "item" as const,
      label: capture.text,
      meta: "Library · Captured this session",
      searchText: capture.context ?? "",
    })),
  ]
    .filter((item) =>
      `${item.label} ${item.meta} ${item.searchText ?? ""}`
        .toLowerCase()
        .includes(query.toLowerCase()),
    )
    .slice(0, 10);
  return (
    <Dialog
      title="Search"
      opener={opener}
      onClose={onClose}
      initialFocus="#search-input"
    >
      <div className="search-form">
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
            <p className="muted search-empty">Nothing matched.</p>
          )}
        </div>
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

export function AppChrome({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { openCapture, openSearch } = useCamp();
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
          <p className="demo-note">
            ✦ Camp log
            <br />
            <span>Fixture data · session only</span>
          </p>
        </div>
      </aside>
      <header className="topbar">
        <div className="crumb">
          <Moon size={16} aria-hidden="true" />
          <span>Your camp</span>
          <b>/</b>
          <strong>
            {pathname === "/"
              ? "Hideout"
              : pathname
                  .slice(1)
                  .replace(/\b\w/g, (letter) => letter.toUpperCase())}
          </strong>
        </div>
        <div className="top-actions">
          <span className="starlight">✦ 120 starlight</span>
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
