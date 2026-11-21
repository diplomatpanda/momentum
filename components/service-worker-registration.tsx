"use client";

import { useEffect } from "react";

export function ServiceWorkerRegistration() {
  useEffect(() => {
    // Service workers and installable share targets require a secure context.
    // localhost/127.0.0.1 are treated as secure by browsers for development;
    // plain HTTP LAN deployments intentionally retain the normal HTTP flow.
    // Do not register against Next's development HMR graph: it changes hashed
    // chunks while running and would make an offline dev reload misleading.
    if (
      process.env.NODE_ENV !== "production" ||
      !window.isSecureContext ||
      !("serviceWorker" in navigator)
    )
      return;
    void navigator.serviceWorker.register("/service-worker.js", { scope: "/" });
  }, []);
  return null;
}
