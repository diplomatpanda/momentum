"use client";

import { useEffect, useState } from "react";
import { readLibrary, useCamp, type Capture } from "./camp";
import { LibraryScreen } from "./screens";
import { LibraryDiscover } from "./library-discover";
import Link from "next/link";
import { PeopleView } from "./people-view";

type SavedTab =
  "Discover" | "Browse" | "Notes" | "Review" | "Archived" | "People";
type ArchiveLoad = { revision: number; items: Capture[]; error?: string };

export function SavedLibrary({
  initialTab,
  initialPersonId,
}: {
  initialTab: SavedTab;
  initialPersonId?: string;
}) {
  const {
    openCapture,
    captures,
    capturesLoading,
    capturesError,
    refreshCaptures,
    archiveRevision,
  } = useCamp();
  const [tab, setTab] = useState<SavedTab>(initialTab);
  const [reload, setReload] = useState(0);
  const [archive, setArchive] = useState<ArchiveLoad | null>(null);
  const showingArchive = tab === "Archived";
  const revision = archiveRevision + reload;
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
    if (next === "Archived" && !showingArchive) setReload((value) => value + 1);
    setTab(next);
  };

  return (
    <>
      <div className="library-source-link">
        <Link href="/library/vault">Browse Obsidian originals →</Link>
      </div>
      <LibraryScreen
        captures={captures}
        archived={archive?.revision === revision ? archive.items : []}
        savedTab={tab}
        onTabChange={onTabChange}
        includeDiscover
        discoverContent={<LibraryDiscover />}
        peopleContent={<PeopleView initialPersonId={initialPersonId} />}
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
