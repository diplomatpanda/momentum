"use client";

import { useCallback, useEffect, useState } from "react";
import {
  syncCaptureOutbox,
  type CaptureOutboxSyncResult,
} from "../lib/capture-outbox";
import { syncTaskOutbox } from "../lib/task-outbox";

import { clearQuickCaptureDraft } from "../lib/quick-capture-draft";

export function useCaptureSync(
  enabled: boolean,
  refreshLibrary: () => Promise<unknown>,
) {
  const [result, setResult] = useState<CaptureOutboxSyncResult | null>(null);
  const sync = useCallback(async () => {
    const next = await syncCaptureOutbox();
    for (const { record } of next.acknowledged)
      clearQuickCaptureDraft(record.requestId);
    setResult(next);
    return next;
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const drain = () => {
      if (navigator.onLine)
        void sync()
          .then(() => syncTaskOutbox())
          .catch(() => undefined);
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
