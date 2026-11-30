"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { OfflineWorkspace } from "./offline-workspace";
import {
  getOfflineWorkspaceClient,
  type OfflineWorkspaceState,
} from "../lib/offline-workspace-client";

export function ConnectivityShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [state, setState] = useState<OfflineWorkspaceState | null>(null);
  const [local, setLocal] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  useEffect(() => {
    const client = getOfflineWorkspaceClient();
    const refresh = () => setDisconnected(!navigator.onLine);
    const offline = () => {
      setDisconnected(true);
      // A form already being edited stays mounted. Switching to its offline
      // counterpart must be a deliberate choice when focus is inside a form.
      const focused = document.activeElement;
      if (
        !focused?.closest(
          "form,[role=dialog],textarea,input,[contenteditable=true]",
        )
      )
        setLocal(true);
    };
    if (!navigator.onLine) offline();
    window.addEventListener("offline", offline);
    window.addEventListener("online", refresh);
    const unsubscribe = client.subscribe((event) => {
      if (event.type === "state") setState(event.state);
      if (event.type === "error" && event.error instanceof TypeError)
        setDisconnected(true);
      if (event.type === "sync") refresh();
    });
    return () => {
      unsubscribe();
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", refresh);
    };
  }, []);
  return (
    <>
      {local ? (
        <div className="workspace-connectivity">
          <span>
            {disconnected
              ? "Using the device workspace"
              : "Connection available"}
          </span>
          <button
            type="button"
            onClick={() => {
              setLocal(false);
              if (!disconnected) router.refresh();
            }}
          >
            {disconnected
              ? "Return to previous screen"
              : "Return to connected workspace"}
          </button>
        </div>
      ) : (
        (disconnected || (state?.pending ?? 0) > 0) && (
          <div className="workspace-connectivity" aria-label="Workspace sync">
            <span role="status">
              {disconnected ? "Offline" : `${state?.pending} waiting to sync`}
            </span>
            {disconnected ? (
              <button type="button" onClick={() => setLocal(true)}>
                Open device workspace
              </button>
            ) : (
              <Link href="/offline?view=device">Sync &amp; storage</Link>
            )}
          </div>
        )
      )}
      <div hidden={local}>{children}</div>
      {local && <OfflineWorkspace />}
    </>
  );
}
