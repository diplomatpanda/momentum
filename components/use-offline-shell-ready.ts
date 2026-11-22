"use client";

import { useEffect, useState } from "react";

type ShellReadiness = "checking" | "ready" | "unavailable";

export function useOfflineShellReady(): ShellReadiness {
  const [readiness, setReadiness] = useState<ShellReadiness>("checking");

  useEffect(() => {
    let channel: MessageChannel | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let active = true;

    function check() {
      channel?.port1.close();
      channel = undefined;
      clearTimeout(timer);
      if (!active) return;
      if (!window.isSecureContext || !("serviceWorker" in navigator)) {
        setReadiness("unavailable");
        return;
      }

      const controller = navigator.serviceWorker.controller;
      if (controller) {
        channel = new MessageChannel();
        channel.port1.onmessage = ({ data }) => {
          clearTimeout(timer);
          setReadiness(data === true ? "ready" : "unavailable");
          channel?.port1.close();
        };
        controller.postMessage("momentum-offline-shell-ready", [channel.port2]);
      }
      timer = setTimeout(
        () => {
          channel?.port1.close();
          setReadiness("unavailable");
        },
        controller ? 2_000 : 10_000,
      );
    }

    navigator.serviceWorker?.addEventListener("controllerchange", check);
    void Promise.resolve().then(check);
    return () => {
      active = false;
      clearTimeout(timer);
      channel?.port1.close();
      navigator.serviceWorker?.removeEventListener("controllerchange", check);
    };
  }, []);

  return readiness;
}
