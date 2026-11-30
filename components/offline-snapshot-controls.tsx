"use client";

import { useCallback, useEffect, useState } from "react";
import {
  getOfflineSnapshot,
  pinOfflineSnapshot,
  refreshOfflineSnapshot,
  removeOfflineSnapshot,
  OfflineSnapshotClientError,
} from "../lib/offline-snapshots";
import type {
  OfflineSnapshotKind,
  StoredOfflineSnapshot,
} from "../lib/offline-snapshot-contract";
import { useOfflineShellReady } from "./use-offline-shell-ready";

const dateFormat = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function OfflineSnapshotControls({
  kind,
  id,
  sourceVersion,
}: {
  kind: OfflineSnapshotKind;
  id: string;
  sourceVersion?: number;
}) {
  const [record, setRecord] = useState<StoredOfflineSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<"pin" | "refresh" | "remove" | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const shellReady = useOfflineShellReady();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRecord(await getOfflineSnapshot(kind, id, sourceVersion));
      setError(null);
    } catch (cause) {
      setError(
        cause instanceof OfflineSnapshotClientError
          ? cause.message
          : "Offline copies could not be read on this device.",
      );
    } finally {
      setLoading(false);
    }
  }, [kind, id, sourceVersion]);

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
  }, [load]);
  const stale = Boolean(record?.lastRefreshFailedAt) || !online;

  async function save(action: "pin" | "refresh") {
    if (shellReady !== "ready") {
      setError(
        "The installed offline shell is not ready. Reload and try again.",
      );
      return;
    }
    if (!online) {
      setError(
        "Connect to Momentum before pinning or refreshing an offline copy.",
      );
      return;
    }
    setPending(action);
    setError(null);
    try {
      const next =
        action === "pin"
          ? await pinOfflineSnapshot(kind, id)
          : await refreshOfflineSnapshot(kind, id);
      setRecord(next);
      if (!next)
        setError(
          "This offline copy is no longer pinned. Pin it again while connected.",
        );
    } catch (cause) {
      setError(
        cause instanceof OfflineSnapshotClientError
          ? cause.message
          : "The offline copy was not changed. The previous copy is still available.",
      );
    } finally {
      setPending(null);
    }
  }

  async function remove() {
    setPending("remove");
    setError(null);
    try {
      await removeOfflineSnapshot(kind, id);
      setRecord(null);
    } catch (cause) {
      setError(
        cause instanceof OfflineSnapshotClientError
          ? cause.message
          : "The offline copy could not be removed.",
      );
    } finally {
      setPending(null);
    }
  }

  return (
    <section
      className="offline-snapshot-controls"
      aria-labelledby={`${kind}-offline-heading`}
    >
      <div>
        <h2 id={`${kind}-offline-heading`}>Offline copy</h2>
        {loading ? (
          <p className="form-note">Checking this device…</p>
        ) : record ? (
          <p className="form-note" aria-live="polite">
            Pinned on this device · Last checked{" "}
            {dateFormat.format(new Date(record.validatedAt))}
            {record.lastRefreshFailedAt
              ? " · Refresh failed; showing the previous copy"
              : record.knownSourceVersion
                ? " · Source changed since this copy was pinned"
                : stale
                  ? " · Stale until refreshed"
                  : ""}
          </p>
        ) : (
          <p className="form-note">Not pinned on this device.</p>
        )}
        {shellReady === "unavailable" && (
          <p className="form-note">
            Use the private HTTPS address and let Momentum load before pinning
            or refreshing copies.
          </p>
        )}
      </div>
      <div className="workspace-actions">
        {!record ? (
          <button
            className="secondary-button"
            type="button"
            disabled={loading || pending !== null || shellReady !== "ready"}
            onClick={() => void save("pin")}
          >
            {pending === "pin" ? "Pinning…" : "Pin for offline"}
          </button>
        ) : (
          <>
            <button
              className="secondary-button"
              type="button"
              disabled={pending !== null || shellReady !== "ready"}
              onClick={() => void save("refresh")}
            >
              {pending === "refresh" ? "Refreshing…" : "Refresh copy"}
            </button>
            <button
              className="secondary-button"
              type="button"
              disabled={pending !== null}
              onClick={() => void remove()}
            >
              {pending === "remove" ? "Removing…" : "Remove copy"}
            </button>
          </>
        )}
      </div>
      {error && (
        <p className="workspace-notice" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
