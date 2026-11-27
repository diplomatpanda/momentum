"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { HideoutBriefing } from "../lib/hideout";
import { workspaceLabel } from "../lib/workspace";

const continuityDate = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeZone: "UTC",
});

export function LocalBriefing({ briefing }: { briefing: HideoutBriefing }) {
  const router = useRouter();
  const [dismissed, setDismissed] = useState(false);
  const { continuity, blocker } = briefing;

  return (
    <section
      className="section-block local-briefing"
      aria-labelledby="local-briefing-title"
    >
      <div className="section-title local-briefing-heading">
        <div>
          <h2 id="local-briefing-title">Local briefing</h2>
          <p className="tiny-note">Factual workspace records only</p>
        </div>
      </div>
      {continuity && (
        <article className="panel project-continuity-card">
          <div className="section-title project-continuity-heading">
            <h3>Continue a project</h3>
            <span className="project-state">
              {workspaceLabel(continuity.projectState)}
            </span>
          </div>
          <h4>
            <Link href={"/quests/projects/" + continuity.projectId}>
              {continuity.projectName}
            </Link>
          </h4>
          {continuity.selectionReason && (
            <p className="tiny-note">{continuity.selectionReason}</p>
          )}
          {continuity.latestActivityAt && (
            <p className="tiny-note">
              Last recorded activity:{" "}
              {continuityDate.format(new Date(continuity.latestActivityAt))}
            </p>
          )}
          {continuity.checkpoint ? (
            <dl className="project-continuity-facts">
              {continuity.checkpoint.lastDecision && (
                <div>
                  <dt>Last decision</dt>
                  <dd>{continuity.checkpoint.lastDecision}</dd>
                </div>
              )}
              {continuity.checkpoint.nextAction && (
                <div>
                  <dt>Your saved next action</dt>
                  <dd>{continuity.checkpoint.nextAction}</dd>
                </div>
              )}
            </dl>
          ) : (
            <p className="tiny-note">No checkpoint saved.</p>
          )}
          {continuity.nextQuest && (
            <p>
              <strong>Suggested from the quest queue</strong>{" "}
              <Link href={"/quests/" + continuity.nextQuest.id}>
                {continuity.nextQuest.title}
              </Link>{" "}
              <span className="workspace-state">
                {workspaceLabel(continuity.nextQuest.status)}
              </span>
            </p>
          )}
          {continuity.review && (
            <p>
              {continuity.review.label}:{" "}
              <Link
                href={
                  continuity.review.runId
                    ? `/runs/${continuity.review.runId}`
                    : `/quests/${continuity.review.questId}`
                }
              >
                {continuity.review.questTitle}
              </Link>
            </p>
          )}
          {continuity.activeRun && (
            <p>
              Run still active while paused:{" "}
              <Link href={`/runs/${continuity.activeRun.runId}`}>
                {continuity.activeRun.questTitle}
              </Link>{" "}
              <span className="workspace-state">
                {continuity.activeRun.status}
              </span>
            </p>
          )}
        </article>
      )}
      {!continuity && !blocker && (
        <div className="panel local-briefing-empty" role="status">
          <strong>No local briefing yet</strong>
          <span>
            Save a project checkpoint or add actionable work to see factual
            links here.
          </span>
        </div>
      )}
      <details className="local-briefing-details">
        <summary>Briefing details</summary>
        {dismissed ? (
          <div className="local-briefing-dismissed-row">
            <p role="status">Local briefing dismissed for this visit.</p>
            <button
              className="secondary-button"
              type="button"
              onClick={() => setDismissed(false)}
            >
              Show briefing
            </button>
          </div>
        ) : (
          <>
            <div className="local-briefing-actions">
              <Link className="secondary-button" href="/movement?mode=briefing">
                Draft briefing
              </Link>
              <button
                className="secondary-button"
                type="button"
                onClick={() => router.refresh()}
              >
                Refresh
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={() => setDismissed(true)}
              >
                Dismiss
              </button>
            </div>
            {blocker && (
              <dl className="panel local-briefing-facts">
                <div className="local-briefing-fact">
                  <dt>Blocked quest</dt>
                  <dd>
                    <Link href={`/quests/${blocker.id}`}>{blocker.title}</Link>
                    <span>{blocker.reason}</span>
                  </dd>
                </div>
              </dl>
            )}
          </>
        )}
      </details>
    </section>
  );
}
