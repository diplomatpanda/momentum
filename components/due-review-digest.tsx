"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { dueKeyForLocalTime } from "../lib/review-digest-time";
const scheduleKey = "momentum:review-digest-schedule";
const doneKey = "momentum:review-digest-collected";

export function DueReviewDigest({ onDigestPage }: { onDigestPage: boolean }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let collecting = false;
    let collected: string | null = null;
    async function check() {
      window.clearTimeout(timer);
      if (controller.signal.aborted || document.hidden || collecting) return;
      let schedule;
      try {
        schedule = JSON.parse(localStorage.getItem(scheduleKey) ?? "null");
      } catch {
        return;
      }
      if (
        !schedule?.enabled ||
        typeof schedule.time !== "string" ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time)
      ) {
        setReady(false);
        return;
      }
      const now = new Date();
      const due = dueKeyForLocalTime(schedule.time, now.getTime());
      const next = new Date(now);
      const [h, m] = schedule.time.split(":").map(Number);
      next.setHours(h, m, 0, 0);
      if (due) next.setDate(next.getDate() + 1);
      let delay = next.getTime() - now.getTime();
      if (due) {
        try {
          if (collected !== due && localStorage.getItem(doneKey) !== due) {
            collecting = true;
            const response = await fetch(
              "/api/product-workflows/review-digest",
              {
                method: "POST",
                signal: controller.signal,
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  requestId: crypto.randomUUID(),
                  status: "collected",
                  payload: { schedule, dueKey: due },
                }),
              },
            );
            if (!response.ok) throw new Error("Digest collection failed.");
            collected = due;
            localStorage.setItem(doneKey, due);
            window.dispatchEvent(new Event("momentum:digest-ready"));
          }
          if (!controller.signal.aborted) setReady(true);
        } catch {
          delay = Math.min(delay, 60000);
        } finally {
          collecting = false;
        }
      } else setReady(false);
      if (!controller.signal.aborted)
        timer = window.setTimeout(() => void check(), Math.max(1000, delay));
    }
    const wake = () => void check();
    const storage = (event: StorageEvent) => {
      if (event.key === scheduleKey || event.key === doneKey) wake();
    };
    timer = window.setTimeout(wake, 0);
    window.addEventListener("storage", storage);
    window.addEventListener("online", wake);
    window.addEventListener("momentum:digest-schedule", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener("storage", storage);
      window.removeEventListener("online", wake);
      window.removeEventListener("momentum:digest-schedule", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, []);
  return ready && !onDigestPage ? (
    <aside className="digest-reminder">
      <Link href="/review-digest">Open today’s review digest</Link>
    </aside>
  ) : null;
}
