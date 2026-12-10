"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  removeSelectedOfflineSnapshots,
  listOfflineSnapshots,
  OfflineSnapshotClientError,
  refreshOfflineSnapshot,
  removeOfflineSnapshot,
} from "../lib/offline-snapshots";
import type { StoredOfflineSnapshot } from "../lib/offline-snapshot-contract";
import { workspaceLabel, storedWorkspaceKindLabel } from "../lib/workspace";
import { SuccessToast, useSuccessToast } from "./success-toast";
import { useCamp } from "./camp";

const dateFormat = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
});

function staleReason(record: StoredOfflineSnapshot, online: boolean) {
  if (record.lastRefreshFailedAt)
    return (
      "Last refresh failed " + dateFormat.format(record.lastRefreshFailedAt)
    );
  if (record.knownSourceVersion)
    return "Source changed since this copy was pinned";
  if (!online) return "Offline · changes cannot be checked";
  if (Date.now() - Date.parse(record.validatedAt) > 7 * 86400000)
    return "Last checked over a week ago";
  return null;
}

function snapshotTitle(record: StoredOfflineSnapshot) {
  return record.selectedQuest?.title ?? record.project?.name ?? "Untitled copy";
}

export function OfflineReader() {
  const { openCapture } = useCamp();
  const [records, setRecords] = useState<StoredOfflineSnapshot[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, showSuccess] = useSuccessToast();
  const [refreshing, setRefreshing] = useState(false);
  const [removal, setRemoval] = useState<StoredOfflineSnapshot[] | null>(null);
  const [removing, setRemoving] = useState(false);
  const [largestFirst, setLargestFirst] = useState(false);
  const [results, setResults] = useState<Record<string, string>>({});
  const sizes = useMemo(
    () =>
      new Map(
        records.map((record) => [
          record.kind + record.id,
          new Blob([JSON.stringify(record)]).size,
        ]),
      ),
    [records],
  );
  const sizeOf = (record: StoredOfflineSnapshot) =>
    sizes.get(record.kind + record.id) ?? 0;
  const displayed = largestFirst
    ? [...records].sort((a, b) => sizeOf(b) - sizeOf(a))
    : records;
  const totalKiB = Math.ceil(
    [...sizes.values()].reduce((sum, size) => sum + size, 0) / 1024,
  );
  const [online, setOnline] = useState(true);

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
    const update = () => setOnline(navigator.onLine !== false);
    const task = window.setTimeout(() => {
      update();
      void load();
    }, 0);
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

  async function refreshStale() {
    if (refreshing || !online) return;
    setRefreshing(true);
    setResults({});
    try {
      for (const record of records.filter((record) =>
        staleReason(record, online),
      )) {
        const key = record.kind + record.id;
        setResults((old) => ({ ...old, [key]: "Refreshing…" }));
        try {
          const next = await refreshOfflineSnapshot(record.kind, record.id);
          setResults((old) => ({
            ...old,
            [key]: next ? "Refreshed" : "No longer pinned",
          }));
        } catch {
          setResults((old) => ({
            ...old,
            [key]: "Refresh failed · retry available",
          }));
        }
      }
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  async function clear() {
    if (!removal?.length || removing) return;
    setRemoving(true);
    try {
      const count = await removeSelectedOfflineSnapshots(removal);
      await load();
      setRemoval(null);
      showSuccess(
        "Removed " + count + " of " + removal.length + " selected copies.",
      );
    } catch {
      setError("Selected offline copies could not be removed.");
    } finally {
      setRemoving(false);
    }
  }
  async function removeCopy(record: StoredOfflineSnapshot) {
    try {
      await removeOfflineSnapshot(record.kind, record.id);
      await load();
    } catch {
      setError(
        "This offline copy could not be removed. It may already have been evicted.",
      );
    }
  }

  async function refreshSelected() {
    if (!selected || !online || refreshing) return;
    setRefreshing(true);
    setError(null);
    showSuccess(null);
    try {
      const next = await refreshOfflineSnapshot(selected.kind, selected.id);
      if (!next) {
        await load();
        setError(
          "This offline copy is no longer available. Enable syncing in Settings → Sync to create it again.",
        );
        return;
      }
      setRecords((current) =>
        current.map((record) =>
          record.kind === next.kind && record.id === next.id ? next : record,
        ),
      );
      showSuccess("Offline copy refreshed.");
    } catch (cause) {
      // Refresh failures deliberately keep the last good copy. Reload the
      // local index so its stale marker is visible without losing the record.
      await load();
      setError(
        cause instanceof OfflineSnapshotClientError
          ? cause.message
          : "Refresh failed. The previous offline copy is still available.",
      );
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <main className="offline-reader workspace-shell">
      <header className="workspace-heading">
        <div>
          <p className="eyebrow">Read-only</p>
          <h1>Offline copies</h1>
          <p className="workspace-subtitle">
            Only pinned project and task copies appear here. Changes require a
            connection.
          </p>
        </div>
        <div className="workspace-actions">
          {online && (
            <Link className="secondary-button" href="/" prefetch={false}>
              Hideout
            </Link>
          )}
          <button
            className="secondary-button"
            type="button"
            onClick={openCapture}
          >
            Capture
          </button>
          <button
            className="secondary-button"
            type="button"
            disabled={!records.length || refreshing}
            onClick={() => setRemoval([...records])}
          >
            Clear pinned copies
          </button>
        </div>
      </header>
      {removal && (
        <section
          className="workspace-panel"
          aria-label="Review pinned copies to remove"
        >
          <h2>Choose copies to remove</h2>
          <button
            type="button"
            disabled={removing}
            onClick={() =>
              setRemoval(
                [...records].sort((a, b) => sizeOf(b) - sizeOf(a)).slice(0, 3),
              )
            }
          >
            Select largest three
          </button>
          <button
            type="button"
            disabled={removing}
            onClick={() => setRemoval([...records])}
          >
            Select all copies
          </button>
          {records.map((record) => (
            <label key={record.kind + record.id}>
              <input
                type="checkbox"
                disabled={removing}
                checked={removal.some(
                  (item) => item.kind === record.kind && item.id === record.id,
                )}
                onChange={(e) =>
                  setRemoval((list) =>
                    e.target.checked
                      ? [...(list ?? []), record]
                      : (list ?? []).filter(
                          (item) =>
                            item.kind !== record.kind || item.id !== record.id,
                        ),
                  )
                }
              />
              {snapshotTitle(record)} · {Math.ceil(sizeOf(record) / 1024)} KB
            </label>
          ))}
          <p>
            {removal.length} selected ·{" "}
            {Math.ceil(
              removal.reduce((total, item) => total + sizeOf(item), 0) / 1024,
            )}{" "}
            KB
          </p>
          <button
            type="button"
            disabled={!removal.length || removing}
            onClick={() => void clear()}
          >
            Remove selected copies
          </button>
          <button
            type="button"
            disabled={removing}
            onClick={() => setRemoval(null)}
          >
            Cancel
          </button>
        </section>
      )}
      {error && (
        <p className="workspace-notice" role="alert">
          {error}
        </p>
      )}
      {successMessage && <SuccessToast message={successMessage} />}
      {loading ? (
        <div className="workspace-empty">
          <p>Reading this device…</p>
        </div>
      ) : !records.length ? (
        <div className="workspace-empty">
          <h2>No pinned offline copies</h2>
          <p>
            Offline copies are managed automatically. Enable syncing in{" "}
            <Link href="/settings#sync" prefetch={false}>
              Settings → Sync
            </Link>
            .
          </p>
        </div>
      ) : (
        <div className="offline-reader-grid">
          <nav className="workspace-panel" aria-label="Pinned offline copies">
            <h2>Pinned copies</h2>
            <p>Approximate saved data: {totalKiB} KiB</p>
            <label>
              <input
                type="checkbox"
                checked={largestFirst}
                onChange={(event) => setLargestFirst(event.target.checked)}
              />
              Largest copies first
            </label>
            <button
              type="button"
              className="secondary-button"
              disabled={
                !online ||
                refreshing ||
                !records.some((record) => staleReason(record, online))
              }
              onClick={() => void refreshStale()}
            >
              Refresh stale copies
            </button>
            <ul className="workspace-record-links">
              {displayed.map((record) => {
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
                        {storedWorkspaceKindLabel(record.kind)} ·{" "}
                        {staleReason(record, online)
                          ? "Stale · " + staleReason(record, online)
                          : "Saved copy"}
                      </span>
                      <span>
                        Saved {dateFormat.format(record.capturedAt)} ·{" "}
                        {Math.ceil(sizeOf(record) / 1024)} KiB
                      </span>
                      {results[record.kind + record.id] && (
                        <span role="status">
                          {results[record.kind + record.id]}
                        </span>
                      )}
                      <span>
                        {record.kind === "project"
                          ? `Project overview, ${record.milestones.length} milestones and ${record.questSummaries.length} task summaries`
                          : record.project
                            ? "Task notes and project overview"
                            : "Task notes"}
                      </span>
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      aria-label={`Remove offline copy of ${title}`}
                      disabled={refreshing}
                      onClick={() => void removeCopy(record)}
                    >
                      Remove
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
              refreshing={refreshing}
              onRefresh={refreshSelected}
              onRemove={() => removeCopy(selected)}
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
  refreshing,
  onRefresh,
  onRemove,
}: {
  record: StoredOfflineSnapshot;
  online: boolean;
  refreshing: boolean;
  onRefresh: () => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const project = record.project;
  return (
    <article
      className="workspace-panel offline-copy-view"
      aria-labelledby="offline-copy-heading"
    >
      <p className="eyebrow">{storedWorkspaceKindLabel(record.kind)} copy</p>
      <h2 id="offline-copy-heading">
        {record.selectedQuest?.title ?? project?.name ?? "Task"}
      </h2>
      <p className="form-note">
        Last checked {dateFormat.format(new Date(record.validatedAt))} ·
        Captured {dateFormat.format(new Date(record.capturedAt))} ·{" "}
        {staleReason(record, online)
          ? "Stale · " + staleReason(record, online)
          : "Saved copy"}
      </p>
      <div className="workspace-actions">
        <button
          className="secondary-button"
          type="button"
          disabled={!online || refreshing}
          onClick={() => void onRefresh()}
        >
          {refreshing ? "Refreshing…" : "Refresh copy"}
        </button>
        <button
          className="secondary-button"
          type="button"
          disabled={refreshing}
          onClick={() => void onRemove()}
        >
          Remove copy
        </button>
      </div>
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
          <h3>Task details</h3>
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
          <h3>Tasks</h3>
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
