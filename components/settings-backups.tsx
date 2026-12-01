"use client";

import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type MouseEvent,
} from "react";
import { Dialog } from "./camp-dialog";
import type { BackupSnapshot, BackupSummary } from "../lib/backup-bridge";
import styles from "./settings-backups.module.css";

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  if (value < 1024 * 1024 * 1024)
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "Unknown date";
}

export function SettingsBackups() {
  const [snapshot, setSnapshot] = useState<BackupSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [selectedBackup, setSelectedBackup] = useState<BackupSummary | null>(
    null,
  );
  const [selectedBackupId, setSelectedBackupId] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [restoreConfirmed, setRestoreConfirmed] = useState(false);
  const [createConfirmed, setCreateConfirmed] = useState(false);
  const [operatorPassphrase, setOperatorPassphrase] = useState("");

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/settings/backups", {
        cache: "no-store",
      });
      const payload = (await response.json()) as BackupSnapshot & {
        error?: string;
      };
      if (!response.ok)
        throw new Error(payload.error ?? "Backups are unavailable.");
      setSnapshot(payload);
      setError("");
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Backups are unavailable.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(() => void refresh(), 0);
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, [refresh]);

  function closeDialog() {
    setSelectedBackup(null);
    setCreateOpen(false);
    setRestoreConfirmed(false);
    setCreateConfirmed(false);
    setOperatorPassphrase("");
  }

  async function submitJob(body: Record<string, unknown>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/settings/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json()) as {
        error?: string;
        jobId?: string;
      };
      if (!response.ok)
        throw new Error(
          payload.error ?? "The backup action could not be queued.",
        );
      setMessage(
        body.action === "restore"
          ? "The restore was queued. Keep Momentum open while the host completes it."
          : "The backup was queued.",
      );
      closeDialog();
      await refresh();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "The backup action could not be queued.",
      );
    } finally {
      setBusy(false);
    }
  }

  function openCreate(event: MouseEvent<HTMLButtonElement>) {
    setOpener(event.currentTarget);
    setCreateOpen(true);
    setError("");
  }

  function openRestoreSelected(event: MouseEvent<HTMLButtonElement>) {
    const backup = snapshot?.backups.find(({ id }) => id === selectedBackupId);
    if (backup) openRestore(backup, event);
  }

  function openRestore(
    backup: BackupSummary,
    event: MouseEvent<HTMLButtonElement>,
  ) {
    setOpener(event.currentTarget);
    setSelectedBackup(backup);
    setRestoreConfirmed(false);
    setOperatorPassphrase("");
    setError("");
  }

  async function restore(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedBackup || !restoreConfirmed || !operatorPassphrase) return;
    await submitJob({
      action: "restore",
      backupId: selectedBackup.id,
      confirmBackupId: selectedBackup.id,
      operatorPassphrase,
    });
  }

  async function create() {
    if (!createConfirmed) return;
    await submitJob({ action: "create", confirmCreate: true });
  }

  const dialogOpen = Boolean(selectedBackup || createOpen);
  const jobActive =
    snapshot?.progress.state === "queued" ||
    snapshot?.progress.state === "running";
  return (
    <div className={styles.section}>
      <div className={styles.body}>
        <div className={styles.actions}>
          <button
            type="button"
            className="button button-primary"
            onClick={openCreate}
            disabled={
              busy ||
              loading ||
              !snapshot ||
              jobActive ||
              snapshot.capabilities.canCreate === false
            }
          >
            Create backup
          </button>
          <button
            type="button"
            className="button button-ghost"
            onClick={openRestoreSelected}
            disabled={
              busy ||
              loading ||
              !snapshot ||
              jobActive ||
              !selectedBackupId ||
              snapshot.capabilities.canRestore === false
            }
          >
            Load backup
          </button>
          <span className={styles.retention}>
            Daily at 03:30 · 14 verified copies retained
          </span>
        </div>
        {loading && <p role="status">Loading backup status…</p>}
        {error && (
          <p className="workspace-notice" role="alert">
            {error}
          </p>
        )}
        {message && (
          <p className="form-note" role="status">
            {message}
          </p>
        )}
        {snapshot && (
          <>
            <p className={styles.progress} role="status">
              {snapshot.progress.state === "idle"
                ? "No backup job is running."
                : snapshot.progress.message}
            </p>
            {snapshot.backups.length ? (
              <div className={styles.list} aria-label="Verified backups">
                {snapshot.backups.map((backup) => (
                  <label className={styles.card} key={backup.id}>
                    <input
                      type="radio"
                      name="settings-backup"
                      value={backup.id}
                      checked={selectedBackupId === backup.id}
                      onChange={() => setSelectedBackupId(backup.id)}
                      disabled={busy || jobActive}
                    />
                    <div>
                      <h3>{backup.name}</h3>
                      <p className={styles.meta}>
                        {formatDate(backup.createdAt)} ·{" "}
                        {formatBytes(backup.sizeBytes)}
                      </p>
                      <p>{backup.contentSummary}</p>
                    </div>
                  </label>
                ))}
              </div>
            ) : (
              <p className={styles.empty}>
                No verified backups are available yet.
              </p>
            )}
          </>
        )}
      </div>
      {dialogOpen && (
        <Dialog
          title={selectedBackup ? "Load backup" : "Create backup"}
          opener={opener}
          onClose={closeDialog}
          initialFocus={
            selectedBackup ? "input[type=checkbox]" : "input[type=checkbox]"
          }
        >
          {selectedBackup ? (
            <form className={styles.dialogForm} onSubmit={restore}>
              <p>
                This will restore the exact verified backup shown below after
                the host performs its safety checks.
              </p>
              <dl className={styles.confirmation}>
                <div>
                  <dt>Name</dt>
                  <dd>{selectedBackup.name}</dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd>{formatDate(selectedBackup.createdAt)}</dd>
                </div>
                <div>
                  <dt>Contents</dt>
                  <dd>{selectedBackup.contentSummary}</dd>
                </div>
              </dl>
              <label className={styles.checkbox}>
                <input
                  type="checkbox"
                  checked={restoreConfirmed}
                  onChange={(event) =>
                    setRestoreConfirmed(event.target.checked)
                  }
                />
                I confirm this exact backup is the one to load.
              </label>
              <label className={styles.field}>
                Operator passphrase
                <input
                  type="password"
                  value={operatorPassphrase}
                  autoComplete="off"
                  onChange={(event) =>
                    setOperatorPassphrase(event.target.value)
                  }
                />
              </label>
              <div className={styles.dialogActions}>
                <button
                  type="submit"
                  className="button button-primary"
                  disabled={busy || !restoreConfirmed || !operatorPassphrase}
                >
                  {busy ? "Queueing…" : "Load backup"}
                </button>
                <button
                  type="button"
                  className="button button-ghost"
                  onClick={closeDialog}
                  disabled={busy}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <div className={styles.dialogForm}>
              <p>
                Create a verified backup of the current workspace and
                attachments on Unraid.
              </p>
              <label className={styles.checkbox}>
                <input
                  type="checkbox"
                  checked={createConfirmed}
                  onChange={(event) => setCreateConfirmed(event.target.checked)}
                />
                I confirm that a new verified backup should be created.
              </label>
              <div className={styles.dialogActions}>
                <button
                  type="button"
                  className="button button-primary"
                  onClick={create}
                  disabled={busy || !createConfirmed}
                >
                  {busy ? "Queueing…" : "Create backup"}
                </button>
                <button
                  type="button"
                  className="button button-ghost"
                  onClick={closeDialog}
                  disabled={busy}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </Dialog>
      )}
    </div>
  );
}
