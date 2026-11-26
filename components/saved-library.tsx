"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { readLibrary, useCamp, type Capture } from "./camp";
import { LibraryScreen } from "./screens";
import { LibraryDiscover } from "./library-discover";
import { PeopleView } from "./people-view";

type SavedTab =
  "Discover" | "Browse" | "Notes" | "Review" | "Archived" | "People";
type ArchiveLoad = { revision: number; items: Capture[]; error?: string };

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
  const showingArchive = tab === "Archived";
  const revision = archiveRevision + reload;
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
