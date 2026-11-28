"use client";

import { useEffect, useState } from "react";
import { localCivilDate } from "../lib/weekly-shortlist";

export type WeeklyAddButtonProps = {
  kind: "task" | "quest" | "review";
  id: string;
};

type Week = { version: number; items: WeeklyAddButtonProps[] };
const pendingReads = new Map<string, Promise<Week>>();
const weeklyChange = "momentum:weekly-selection";

function readWeek(date: string): Promise<Week> {
  const pending = pendingReads.get(date);
  if (pending) return pending;
  const read = fetch(`/api/weekly-shortlist?date=${date}`, {
    cache: "no-store",
  })
    .then(async (response) => {
      if (!response.ok) throw new Error("Weekly list unavailable");
      return (await response.json()).week as Week;
    })
    .finally(() => pendingReads.delete(date));
  pendingReads.set(date, read);
  return read;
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
      void readWeek(localCivilDate())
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
    window.addEventListener(weeklyChange, changed);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
      window.removeEventListener(weeklyChange, changed);
    };
  }, []);

  const selected = week?.items.some(
    (item) => item.kind === kind && item.id === id,
  );
  const full = (week?.items.length ?? 0) >= 25;

  async function add() {
    setSaving(true);
    setFailed(false);
    try {
      const date = localCivilDate();
      const current = await readWeek(date);
      let updated = current;
      if (
        !current.items.some((item) => item.kind === kind && item.id === id) &&
        current.items.length < 25
      ) {
        const response = await fetch(`/api/weekly-shortlist?date=${date}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "add",
            expectedVersion: current.version,
            item: { kind, id },
          }),
        });
        const body = await response.json();
        if (response.status === 409 && body.week) setWeek(body.week);
        if (!response.ok) throw new Error("Weekly selection changed");
        updated = body.week;
      }
      window.dispatchEvent(new CustomEvent(weeklyChange, { detail: updated }));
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
          ? "Weekly list full"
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
