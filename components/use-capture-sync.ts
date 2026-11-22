"use client";

import { useCallback, useEffect, useState } from "react";
import {
  syncCaptureOutbox,
  type CaptureOutboxSyncResult,
} from "../lib/capture-outbox";

export function useCaptureSync(
  enabled: boolean,
  refreshLibrary: () => Promise<unknown>,
) {
  const [result, setResult] = useState<CaptureOutboxSyncResult | null>(null);
  const sync = useCallback(async () => {
    const next = await syncCaptureOutbox();
    setResult(next);
    return next;
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const drain = () => {
      if (navigator.onLine) void sync();
    };
    drain();
    window.addEventListener("online", drain);
    return () => window.removeEventListener("online", drain);
  }, [enabled, sync]);

  useEffect(() => {
    if (enabled && result?.acknowledged.length) {
      void refreshLibrary().catch(() => undefined);
    }
  }, [enabled, result, refreshLibrary]);

  return { result, sync };
}
