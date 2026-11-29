"use client";

import { useEffect, useState } from "react";
import {
  currentWeeklyUrl,
  WEEKLY_QUEST_REVIEW_LIMIT,
  weeklyChangeEvent,
  weeklyQuestReviewCount,
} from "../lib/weekly-shortlist";

export type WeeklyAddButtonProps = {
  kind: "task" | "quest" | "review";
  id: string;
};

type Week = {
  weekStart: string;
  version: number;
  items: WeeklyAddButtonProps[];
};
let pendingRead: Promise<Week> | null = null;

function readWeek(): Promise<Week> {
  if (pendingRead) return pendingRead;
  pendingRead = fetch(currentWeeklyUrl, { cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) throw new Error("Weekly list unavailable");
      return (await response.json()).week as Week;
    })
    .finally(() => {
      pendingRead = null;
    });
  return pendingRead;
}

export function WeeklyAddButton({ kind, id }: WeeklyAddButtonProps) {
  const [week, setWeek] = useState<Week | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let generation = 0;
    function refresh() {
      const request = ++generation;
      void readWeek()
        .then((result) => {
          if (active && request === generation) setWeek(result);
        })
        .catch(() => {});
    }
    function changed(event: Event) {
      ++generation;
      setWeek((event as CustomEvent<Week>).detail);
    }
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener(weeklyChangeEvent, changed);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
      window.removeEventListener(weeklyChangeEvent, changed);
    };
  }, []);

  const selected = week?.items.some(
    (item) => item.kind === kind && item.id === id,
  );
  const full =
    kind !== "task" &&
    weeklyQuestReviewCount(week?.items ?? []) >= WEEKLY_QUEST_REVIEW_LIMIT;

  async function add() {
    setSaving(true);
    setFailed(false);
    try {
      const current = await readWeek();
      let updated = current;
      if (
        !current.items.some((item) => item.kind === kind && item.id === id) &&
        (kind === "task" ||
          weeklyQuestReviewCount(current.items) < WEEKLY_QUEST_REVIEW_LIMIT)
      ) {
        const response = await fetch(currentWeeklyUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "add",
            weekStart: current.weekStart,
            expectedVersion: current.version,
            item: { kind, id },
          }),
        });
        const body = await response.json();
        if (response.status === 409 && body.week) setWeek(body.week);
        if (!response.ok) throw new Error("Weekly selection changed");
        updated = body.week;
      }
      window.dispatchEvent(
        new CustomEvent(weeklyChangeEvent, { detail: updated }),
      );
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <button
      className="secondary-button"
      type="button"
      disabled={saving || selected || full}
      onClick={add}
    >
      {selected
        ? "Added this week"
        : full
          ? "Quest and review limit reached"
          : saving
            ? "Adding…"
            : failed
              ? "Try again"
              : kind === "review"
                ? "Review this week"
                : "Add this week"}
    </button>
  );
}
