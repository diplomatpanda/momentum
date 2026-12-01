"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { startOfflineWorkspaceClient } from "../lib/offline-workspace-client";
import {
  ATTACHMENT_SYNC_EVENT,
  syncAttachmentUploads,
} from "../lib/attachment-outbox";

export async function requestOfflineWorkspaceSync() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator))
    return;
  const registration = await navigator.serviceWorker.ready.catch(() => null);
  const sync = (
    registration as
      | (ServiceWorkerRegistration & {
          sync?: { register: (tag: string) => Promise<void> };
        })
      | null
  )?.sync;
  await sync?.register("momentum-offline-workspace").catch(() => undefined);
  registration?.active?.postMessage("momentum-offline-sync");
}

export function ServiceWorkerRegistration() {
  const ownerWorkspace = usePathname() !== "/presentation";
  useEffect(() => {
    const drain = () => void syncAttachmentUploads();
    drain();
    window.addEventListener("online", drain);
    window.addEventListener(ATTACHMENT_SYNC_EVENT, drain);
    return () => {
      window.removeEventListener("online", drain);
      window.removeEventListener(ATTACHMENT_SYNC_EVENT, drain);
    };
  }, []);

  useEffect(() => {
    // Service workers and installable share targets require a secure context.
    // localhost/127.0.0.1 are treated as secure by browsers for development;
    // plain HTTP LAN deployments intentionally retain the normal HTTP flow.
    // Do not register against Next's development HMR graph: it changes hashed
    // chunks while running and would make an offline dev reload misleading.
    if (
      !ownerWorkspace ||
      process.env.NODE_ENV !== "production" ||
      !window.isSecureContext ||
      !("serviceWorker" in navigator)
    )
      return;
    let disposed = false;
    void navigator.serviceWorker
      .register("/service-worker.js", { scope: "/" })
      .then(() => {
        if (!disposed) startOfflineWorkspaceClient();
        void requestOfflineWorkspaceSync();
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [ownerWorkspace]);
  return null;
}
