"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { OfflineWorkspace } from "../../components/offline-workspace";
import { SettingsBackups } from "../../components/settings-backups";
import styles from "./settings.module.css";

type SettingsSection = "backups" | "sync";
type OpenSections = Record<SettingsSection, boolean>;

function sectionFromHash(hash: string): SettingsSection | null {
  const value = hash.replace(/^#/, "");
  return value === "backups" || value === "sync" ? value : null;
}

export default function SettingsPage() {
  const [openSections, setOpenSections] = useState<OpenSections>({
    backups: false,
    sync: false,
  });

  const readHash = useCallback(() => {
    const section = sectionFromHash(window.location.hash);
    if (section) {
      setOpenSections((current) => ({ ...current, [section]: true }));
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(readHash, 0);
    window.addEventListener("hashchange", readHash);
    return () => {
      window.clearTimeout(initial);
      window.removeEventListener("hashchange", readHash);
    };
  }, [readHash]);

  function toggle(section: SettingsSection) {
    const nextOpen = !openSections[section];
    setOpenSections((current) => ({ ...current, [section]: nextOpen }));
    const url = new URL(window.location.href);
    url.hash = nextOpen ? section : "";
    window.history.replaceState(window.history.state, "", url);
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1>Settings</h1>
        <Link className="secondary-button" href="/prompts">
          Task delegation
        </Link>
      </header>

      <section className={styles.section} id="backups" aria-label="Backups">
        <button
          type="button"
          className={styles.sectionToggle}
          aria-expanded={openSections.backups}
          aria-controls="backups-content"
          onClick={() => toggle("backups")}
        >
          <span>
            <span className={styles.sectionLabel}>Backups</span>
            <span className={styles.sectionHint}>
              Create and load verified workspace backups
            </span>
          </span>
          <span aria-hidden="true">{openSections.backups ? "−" : "+"}</span>
        </button>
        <div
          id="backups-content"
          className={styles.sectionContent}
          hidden={!openSections.backups}
        >
          {openSections.backups && <SettingsBackups />}
        </div>
      </section>

      <section className={styles.section} id="sync" aria-label="Sync">
        <button
          type="button"
          className={styles.sectionToggle}
          aria-expanded={openSections.sync}
          aria-controls="sync-content"
          onClick={() => toggle("sync")}
        >
          <span>
            <span className={styles.sectionLabel}>Sync</span>
            <span className={styles.sectionHint}>
              Device status, queued changes, and conflicts
            </span>
          </span>
          <span aria-hidden="true">{openSections.sync ? "−" : "+"}</span>
        </button>
        <div
          id="sync-content"
          className={styles.sectionContent}
          hidden={!openSections.sync}
        >
          {openSections.sync && (
            <OfflineWorkspace initialPath="/device" deviceOnly embedded />
          )}
        </div>
      </section>

      <section className={styles.section} id="archive" aria-label="Archive">
        <div className={styles.archiveCard}>
          <div>
            <span className={styles.sectionLabel}>Archive</span>
            <span className={styles.sectionHint}>
              Browse and restore saved items that have been archived
            </span>
          </div>
          <Link className="secondary-button" href="/settings/archive">
            Open archive
          </Link>
        </div>
      </section>
    </div>
  );
}
