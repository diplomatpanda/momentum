"use client";

import { useCallback, useEffect, useState } from "react";
import {
  syncCaptureOutbox,
  type CaptureOutboxSyncResult,
} from "../lib/capture-outbox";
import { syncTaskOutbox } from "../lib/task-outbox";
import { syncWorkspaceCaptureOutbox } from "../lib/workspace-capture-outbox";
import {
  libraryCaptureReceipt,
  type QuickCaptureReceipt,
} from "../lib/quick-capture";

import { clearQuickCaptureDraft } from "../lib/quick-capture-draft";

export function useCaptureSync(
  enabled: boolean,
  refreshLibrary: () => Promise<unknown>,
  showSharedReceipts: boolean,
) {
  const [result, setResult] = useState<CaptureOutboxSyncResult | null>(null);
  const [replay, setReplay] = useState<{
    acknowledged: { requestId: string; receipt: QuickCaptureReceipt }[];
  } | null>(null);
  const sync = useCallback(async () => {
    const next = await syncCaptureOutbox();
    for (const { record } of next.acknowledged)
      clearQuickCaptureDraft(record.requestId);
    setResult(next);
    return next;
  }, []);

  const drain = useCallback(async () => {
    const [library, tasks, workspace, linked] = await Promise.allSettled([
      sync(),
      syncTaskOutbox(),
      syncWorkspaceCaptureOutbox(),
      syncWorkspaceCaptureOutbox("linked"),
    ]);
    const acknowledged: NonNullable<typeof replay>["acknowledged"] = [];
    if (library.status === "fulfilled") {
      for (const { record, item } of library.value.acknowledged) {
        if (record.quickCapture || showSharedReceipts)
          acknowledged.push({
            requestId: record.requestId,
            receipt: libraryCaptureReceipt(item, record.kind),
          });
      }
    }
    if (tasks.status === "fulfilled") {
      for (const { record, task } of tasks.value.acknowledged) {
        if (record.quickCapture) clearQuickCaptureDraft(record.requestId);
        acknowledged.push({
          requestId: record.requestId,
          receipt: {
            type: "task",
            id: task.id,
            ...(record.addToThisWeek ? { addToThisWeek: true } : {}),
          },
        });
      }
    }
    for (const queue of [workspace, linked]) {
      if (queue.status !== "fulfilled") continue;
      for (const { record, entity } of queue.value.acknowledged) {
        clearQuickCaptureDraft(record.requestId);
        acknowledged.push({
          requestId: record.requestId,
          receipt: {
            type: record.type,
            id: entity.id,
            ...(record.addToThisWeek ? { addToThisWeek: true } : {}),
          },
        });
      }
    }
    setReplay({ acknowledged });
  }, [showSharedReceipts, sync]);

  useEffect(() => {
    if (!enabled) return;
    const whenOnline = () => {
      if (navigator.onLine) void drain();
    };
    const initial = window.setTimeout(whenOnline, 0);
    window.addEventListener("online", whenOnline);
    return () => {
      window.clearTimeout(initial);
      window.removeEventListener("online", whenOnline);
    };
  }, [enabled, drain]);

  useEffect(() => {
    if (enabled && result?.acknowledged.length) {
      void refreshLibrary().catch(() => undefined);
    }
  }, [enabled, result, refreshLibrary]);

  return { result, sync, replay, drain };
}
