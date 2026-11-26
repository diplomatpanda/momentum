"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { readLibrary, useCamp, type Capture } from "./camp";
import { LibraryScreen } from "./screens";
import { LibraryDiscover } from "./library-discover";
import { PeopleView } from "./people-view";

type SavedTab =
  "Discover" | "Browse" | "Notes" | "Review" | "Archived" | "People";
type ArchiveLoad = { revision: number; items: Capture[]; error?: string };
type LibraryPosition = {
  path: string;
  anchorId: string | null;
  anchorTop: number | null;
  scrollY: number;
};

const libraryPositionKey = "momentum:library-position";
function libraryHeaderOffset() {
  const header = document.querySelector<HTMLElement>(".topbar");
  return Math.max(72, (header?.getBoundingClientRect().bottom ?? 0) + 16);
}

function libraryTabQuery(tab: SavedTab) {
  const params = new URLSearchParams();
  if (tab === "Discover") params.set("view", "discover");
  if (tab === "Notes") params.set("view", "notes");
  if (tab === "Review") params.set("view", "review");
  if (tab === "People") params.set("view", "people");
  if (tab === "Archived") params.set("status", "archived");
  const query = params.toString();
  return query ? `/library?${query}` : "/library";
}

export function SavedLibrary() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const {
    openCapture,
    captures,
    capturesLoading,
    capturesError,
    refreshCaptures,
    archiveRevision,
  } = useCamp();
  const view = searchParams.get("view");
  const tab: SavedTab =
    view === "people"
      ? "People"
      : view === "discover"
        ? "Discover"
        : view === "notes"
          ? "Notes"
          : searchParams.get("status") === "archived"
            ? "Archived"
            : view === "review"
              ? "Review"
              : "Browse";
  const person = tab === "People" ? searchParams.get("person") : null;
  const [reload, setReload] = useState(0);
  const [archive, setArchive] = useState<ArchiveLoad | null>(null);
  const positionRestored = useRef(false);
  const showingArchive = tab === "Archived";
  const revision = archiveRevision + reload;
  const viewPath = pathname + "?" + searchParams.toString();
  const loading = showingArchive
    ? archive?.revision !== revision
    : capturesLoading;
  useEffect(() => {
    try {
      const query = searchParams.toString();
      window.sessionStorage.setItem(
        "momentum:library-return",
        `${pathname}${query ? `?${query}` : ""}`,
      );
    } catch {
      // Library navigation remains usable when browser storage is unavailable.
    }
  }, [pathname, searchParams]);

  useEffect(() => {
    positionRestored.current = false;
    if (pathname !== "/library") return;
    let frame = 0;
    let leaving = false;
    const savePosition = (selected?: HTMLElement) => {
      if (!positionRestored.current || leaving) return;
      const cards = Array.from(
        document.querySelectorAll<HTMLElement>("[data-library-item-id]"),
      );
      if (!cards.length) return;
      const headerOffset = libraryHeaderOffset();
      const anchor =
        selected ??
        cards.find(
          (card) => card.getBoundingClientRect().top >= headerOffset,
        ) ??
        cards.at(-1) ??
        null;
      try {
        window.sessionStorage.setItem(
          libraryPositionKey,
          JSON.stringify({
            path: viewPath,
            anchorId: anchor?.dataset.libraryItemId ?? null,
            anchorTop: anchor?.getBoundingClientRect().top ?? null,
            scrollY: window.scrollY,
          } satisfies LibraryPosition),
        );
      } catch {
        // Browsing remains usable when browser storage is unavailable.
      }
    };
    const flushPosition = () => savePosition();
    const flushCardNavigation = (event: Event) => {
      const target = event.target;
      const card =
        target instanceof Element &&
        target.closest<HTMLElement>("a[data-library-item-id]");
      if (
        !card ||
        !(event instanceof MouseEvent) ||
        event.ctrlKey ||
        event.shiftKey ||
        event.metaKey ||
        event.altKey
      )
        return;
      savePosition(card);
      leaving = true;
    };
    const onScroll = () => {
      if (!frame)
        frame = window.requestAnimationFrame(() => {
          frame = 0;
          savePosition();
        });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", flushPosition);
    document.addEventListener("visibilitychange", flushPosition);
    document.addEventListener("click", flushCardNavigation, true);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", flushPosition);
      document.removeEventListener("visibilitychange", flushPosition);
      document.removeEventListener("click", flushCardNavigation, true);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [pathname, viewPath]);

  useEffect(() => {
    if (pathname !== "/library" || loading || positionRestored.current) return;
    let position: LibraryPosition | null = null;
    try {
      const raw = window.sessionStorage.getItem(libraryPositionKey);
      if (raw) position = JSON.parse(raw) as LibraryPosition;
    } catch {
      position = null;
    }
    if (!position || position.path !== viewPath) {
      positionRestored.current = true;
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      const anchor = position?.anchorId
        ? document.querySelector<HTMLElement>(
            `[data-library-item-id="${CSS.escape(position.anchorId)}"]`,
          )
        : null;
      if (anchor && position?.anchorTop != null) {
        const headerOffset = libraryHeaderOffset();
        const desiredTop = Math.min(
          Math.max(position.anchorTop, headerOffset),
          Math.max(headerOffset, window.innerHeight - 80),
        );
        window.scrollTo({
          top: window.scrollY + anchor.getBoundingClientRect().top - desiredTop,
          behavior: "auto",
        });
      } else {
        window.scrollTo({ top: position?.scrollY ?? 0, behavior: "auto" });
      }
      positionRestored.current = true;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [loading, pathname, viewPath]);
  useEffect(() => {
    if (!showingArchive) return;
    const controller = new AbortController();
    void readLibrary("", "archived", controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setArchive({ revision, items });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setArchive({
            revision,
            items: [],
            error: "Archived items could not be loaded.",
          });
      });
    const refresh = () => setReload((value) => value + 1);
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [showingArchive, revision]);

  const onTabChange = (next: SavedTab) => {
    if (next === tab) return;
    if (next === "Archived" && !showingArchive) setReload((value) => value + 1);
    try {
      window.sessionStorage.removeItem(libraryPositionKey);
    } catch {
      // Tab changes remain usable when browser storage is unavailable.
    }
    window.scrollTo({ top: 0, behavior: "auto" });
    window.history.pushState(null, "", libraryTabQuery(next));
  };

  return (
    <>
      <LibraryScreen
        captures={captures}
        archived={archive?.revision === revision ? archive.items : []}
        savedTab={tab}
        onTabChange={onTabChange}
        includeDiscover
        discoverContent={<LibraryDiscover />}
        peopleContent={
          <PeopleView key={person} initialPersonId={person ?? undefined} />
        }
        capturesLoading={
          showingArchive ? archive?.revision !== revision : capturesLoading
        }
        capturesError={showingArchive ? archive?.error : capturesError}
        onRetry={
          showingArchive
            ? () => setReload((value) => value + 1)
            : () => void refreshCaptures().catch(() => undefined)
        }
        realOnly
        onCapture={openCapture}
      />
    </>
  );
}
