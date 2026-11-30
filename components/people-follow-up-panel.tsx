"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { FollowUpListRow, FollowUpListView } from "../lib/db/people-follow-ups";
import { createBrowserRequestId } from "../lib/browser-request-id";

const views = ["overdue", "today", "upcoming", "completed"] as const;
type View = Exclude<FollowUpListView, "all">;

function dateAfterDays(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

export function PeopleFollowUpPanel() {
  const [view, setView] = useState<View>("overdue");
  const [refresh, setRefresh] = useState(0);
  const [rows, setRows] = useState<FollowUpListRow[] | null>(null);
  const [counts, setCounts] = useState<Record<View, number | null>>({ overdue: null, today: null, upcoming: null, completed: null });
  const [dates, setDates] = useState<Record<string, string>>({});
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all(views.map(async (option) => {
      const response = await fetch(`/api/people/follow-ups?view=${option}&limit=50`, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("Follow-ups unavailable.");
      const body = (await response.json()) as { followUps: FollowUpListRow[]; total: number };
      return [option, body.followUps, body.total] as const;
    })).then((result) => {
      if (controller.signal.aborted) return;
      setCounts(Object.fromEntries(result.map(([option, , total]) => [option, total])) as Record<View, number>);
      setRows(result.find(([option]) => option === view)?.[1] ?? []);
    }).catch(() => {
      if (!controller.signal.aborted) { setRows(null); setCounts({ overdue: null, today: null, upcoming: null, completed: null }); }
    });
    return () => controller.abort();
  }, [refresh, view]);

  async function act(row: FollowUpListRow, action: "complete" | "snooze" | "reschedule", overrideDate?: string) {
    if (pendingId) return;
    const date = overrideDate ?? dates[row.id];
    if (action !== "complete" && !date) { setMessage("Choose a date before changing this follow-up."); return; }
    setPendingId(row.id); setMessage(null);
    try {
      const response = await fetch(`/api/people/${row.personId}/interactions/${row.id}/follow-up`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: createBrowserRequestId(), action, version: row.version, expectedFollowUpOn: row.followUpOn, expectedSnoozedUntil: row.followUpSnoozedUntil, ...(action === "snooze" ? { until: date } : {}), ...(action === "reschedule" ? { followUpOn: date } : {}) }),
      });
      if (!response.ok) { const body = (await response.json()) as { error?: string }; setMessage(body.error ?? "The follow-up could not be updated."); }
      else heading.current?.focus();
    } catch { setMessage("The update could not be confirmed. Check the refreshed list."); }
    finally { setPendingId(null); setRefresh((value) => value + 1); }
  }

  return <section className="people-review panel" aria-labelledby="next-action-title">
    <span className="eyebrow">Next actions</span>
    <h3 id="next-action-title" ref={heading} tabIndex={-1}>Follow-ups</h3>
    <div className="people-follow-up-filters" role="group" aria-label="Follow-up view">
      {views.map((option) => <button key={option} type="button" className="secondary-button" aria-pressed={view === option} onClick={() => setView(option)}>{option[0].toUpperCase() + option.slice(1)}{counts[option] === null ? "" : ` (${counts[option]})`}</button>)}
    </div>
    {rows === null && <div className="editor-callout editor-conflict" role="alert"><p>Follow-ups are unavailable in this workspace.</p><button type="button" className="secondary-button" onClick={() => setRefresh((value) => value + 1)}>Retry</button></div>}
    {rows?.length === 0 && <p className="empty-note">No follow-ups in this view.</p>}
    {rows?.map((row) => <article className="interaction-card" key={row.id}>
      <Link href={`/library?view=people&person=${encodeURIComponent(row.personId)}#person-${row.personId}`}><strong>{row.personDisplayName}</strong></Link>
      <p className="form-note">Due <time dateTime={row.followUpOn}>{row.followUpOn}</time></p>
      {row.bucket !== "completed" && <>
        <label className="form-note" htmlFor={`follow-up-date-${row.id}`}>Snooze or reschedule date</label>
        <input id={`follow-up-date-${row.id}`} type="date" disabled={pendingId === row.id} value={dates[row.id] ?? ""} onChange={(event) => setDates((current) => ({ ...current, [row.id]: event.target.value }))} />
        <div className="people-actions"><button type="button" className="secondary-button" disabled={pendingId !== null} onClick={() => void act(row, "complete")}>Complete</button><button type="button" className="secondary-button" disabled={pendingId !== null || !dates[row.id]} onClick={() => void act(row, "reschedule")}>Reschedule</button><button type="button" className="link-button" disabled={pendingId !== null} onClick={() => void act(row, "reschedule", dateAfterDays(7))}>In 1 week</button></div>
      </>}
    </article>)}
    {message && <p className="form-note" role="status">{message}</p>}
  </section>;
}
