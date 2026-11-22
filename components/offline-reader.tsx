"use client";

import { useEffect, useMemo, useState } from "react";
import {
  clearOfflineSnapshots,
  listOfflineSnapshots,
  OfflineSnapshotClientError,
  removeOfflineSnapshot,
} from "../lib/offline-snapshots";
import type { StoredOfflineSnapshot } from "../lib/offline-snapshot-contract";
import { workspaceLabel } from "../lib/workspace";

const dateFormat = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
});

function isStale(record: StoredOfflineSnapshot, online: boolean) {
  return Boolean(record.lastRefreshFailedAt) || !online;
}

export function OfflineReader() {
  const [records, setRecords] = useState<StoredOfflineSnapshot[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false,
  );

  async function load() {
    setLoading(true);
    try {
      const next = await listOfflineSnapshots();
      setRecords(next);
      setSelectedKey((current) =>
        current &&
        next.some((record) => `${record.kind}:${record.id}` === current)
          ? current
          : next[0]
            ? `${next[0].kind}:${next[0].id}`
            : null,
      );
      setError(null);
    } catch (cause) {
      setError(
        cause instanceof OfflineSnapshotClientError
          ? cause.message
          : "Pinned offline copies could not be read. The browser may have evicted them.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.clearTimeout(task);
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  const selected = useMemo(
    () =>
      records.find((record) => `${record.kind}:${record.id}` === selectedKey) ??
      null,
    [records, selectedKey],
  );

  async function clear() {
    if (!window.confirm("Clear all pinned offline copies from this device?"))
      return;
    try {
      await clearOfflineSnapshots();
      setRecords([]);
      setSelectedKey(null);
      setError(null);
    } catch {
      setError("Pinned offline copies could not be cleared.");
    }
  }

  async function removeSelected() {
    if (!selected) return;
    try {
      await removeOfflineSnapshot(selected.kind, selected.id);
      await load();
    } catch {
      setError(
        "This offline copy could not be removed. It may already have been evicted.",
      );
    }
  }

  return (
    <main className="offline-reader workspace-shell">
      <header className="workspace-heading">
        <div>
          <p className="eyebrow">Read-only</p>
          <h1>Offline copies</h1>
          <p className="workspace-subtitle">
            Only pinned project and quest copies appear here. Changes require a
            connection.
          </p>
        </div>
        <div className="workspace-actions">
          <a className="secondary-button" href="/capture">
            Capture
          </a>
          <button
            className="secondary-button"
            type="button"
            disabled={!records.length}
            onClick={() => void clear()}
          >
            Clear pinned copies
          </button>
        </div>
      </header>
      {error && (
        <p className="workspace-notice" role="alert">
          {error}
        </p>
      )}
      {loading ? (
        <div className="workspace-empty">
          <p>Reading this device…</p>
        </div>
      ) : !records.length ? (
        <div className="workspace-empty">
          <h2>No pinned offline copies</h2>
          <p>
            Pin a project or quest while connected. Browser storage may also
            remove copies when space is low.
          </p>
        </div>
      ) : (
        <div className="offline-reader-grid">
          <nav className="workspace-panel" aria-label="Pinned offline copies">
            <h2>Pinned copies</h2>
            <ul className="workspace-record-links">
              {records.map((record) => {
                const recordKey = `${record.kind}:${record.id}`;
                const title =
                  record.selectedQuest?.title ??
                  record.project?.name ??
                  "Untitled copy";
                return (
                  <li key={recordKey}>
                    <button
                      type="button"
                      className="offline-copy-link"
                      aria-pressed={recordKey === selectedKey}
                      onClick={() => setSelectedKey(recordKey)}
                    >
                      <strong>{title}</strong>
                      <span>
                        {record.kind === "project" ? "Project" : "Quest"} ·{" "}
                        {isStale(record, online) ? "Stale" : "Saved copy"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
          {selected && (
            <OfflineCopyView
              record={selected}
              online={online}
              onRemove={removeSelected}
            />
          )}
        </div>
      )}
    </main>
  );
}

function OfflineCopyView({
  record,
  online,
  onRemove,
}: {
  record: StoredOfflineSnapshot;
  online: boolean;
  onRemove: () => Promise<void>;
}) {
  const project = record.project;
  return (
    <article
      className="workspace-panel offline-copy-view"
      aria-labelledby="offline-copy-heading"
    >
      <p className="eyebrow">
        {record.kind === "project" ? "Project copy" : "Quest copy"}
      </p>
      <h2 id="offline-copy-heading">
        {record.selectedQuest?.title ?? project?.name ?? "Quest"}
      </h2>
      <p className="form-note">
        Last checked {dateFormat.format(new Date(record.validatedAt))} ·
        Captured {dateFormat.format(new Date(record.capturedAt))} ·{" "}
        {isStale(record, online) ? "Stale" : "Saved copy"}
      </p>
      <button
        className="secondary-button"
        type="button"
        onClick={() => void onRemove()}
      >
        Remove copy
      </button>
      {project && (
        <div>
          <p>{project.description || "No project description."}</p>
          <p className="workspace-state">{workspaceLabel(project.state)}</p>
          {project.checkpoint && (
            <dl className="resume-checkpoint">
              <div>
                <dt>Last decision</dt>
                <dd>{project.checkpoint.lastDecision || "Not recorded."}</dd>
              </div>
              <div>
                <dt>Next action</dt>
                <dd>{project.checkpoint.nextAction || "Not recorded."}</dd>
              </div>
            </dl>
          )}
        </div>
      )}
      {record.selectedQuest && (
        <section>
          <h3>Quest details</h3>
          <p>{record.selectedQuest.notes || "No notes yet."}</p>
          <p className="workspace-state">
            {workspaceLabel(record.selectedQuest.status)}
          </p>
          {record.selectedQuest.estimateMinutes !== null && (
            <p>{record.selectedQuest.estimateMinutes} min estimated</p>
          )}
          {record.selectedQuest.blockedReason && (
            <p>{record.selectedQuest.blockedReason}</p>
          )}
        </section>
      )}
      {record.milestones.length > 0 && (
        <section>
          <h3>Milestones</h3>
          <ol className="workspace-milestone-list">
            {record.milestones.map((milestone) => (
              <li
                className="workspace-milestone"
                data-completed={milestone.completedAt ? "true" : undefined}
                key={milestone.id}
              >
                <span>{milestone.title}</span>
                <span className="milestone-state">
                  {milestone.completedAt ? "Complete" : "Open"}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
      {record.questSummaries.length > 0 && (
        <section>
          <h3>Quests</h3>
          <ul className="workspace-record-links">
            {record.questSummaries.map((quest) => (
              <li key={quest.id}>
                <span>{quest.title}</span>
                <span>{workspaceLabel(quest.status)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}
