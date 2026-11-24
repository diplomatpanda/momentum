"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { HideoutBriefing } from "../lib/hideout";
import { workspaceLabel } from "../lib/workspace";

export function LocalBriefing({ briefing }: { briefing: HideoutBriefing }) {
  const router = useRouter();
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) {
    return (
      <section
        className="section-block local-briefing local-briefing-dismissed"
        aria-label="Local briefing"
      >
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
      </section>
    );
  }

  const hasFacts = Boolean(
    briefing.project ||
    briefing.checkpoint ||
    briefing.blocker ||
    briefing.nextAction ||
    briefing.review,
  );

  return (
    <section
      className="section-block local-briefing"
      aria-labelledby="local-briefing-title"
    >
      <div className="section-title">
        <div>
          <h2 id="local-briefing-title">Local briefing</h2>
          <p className="tiny-note">Factual workspace records only</p>
        </div>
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
      </div>
      {hasFacts ? (
        <dl className="panel local-briefing-facts">
          {briefing.project && (
            <div className="local-briefing-fact">
              <dt>Project</dt>
              <dd>
                <Link href={`/quests/projects/${briefing.project.id}`}>
                  {briefing.project.name}
                </Link>
                <span>{workspaceLabel(briefing.project.state)}</span>
              </dd>
            </div>
          )}
          {briefing.checkpoint?.lastDecision && (
            <div className="local-briefing-fact">
              <dt>Last decision</dt>
              <dd>
                <Link
                  href={`/quests/projects/${briefing.checkpoint.projectId}`}
                >
                  {briefing.checkpoint.lastDecision}
                </Link>
              </dd>
            </div>
          )}
          {briefing.blocker && (
            <div className="local-briefing-fact">
              <dt>Blocked quest</dt>
              <dd>
                <Link href={`/quests/${briefing.blocker.id}`}>
                  {briefing.blocker.title}
                </Link>
                <span>{briefing.blocker.reason}</span>
              </dd>
            </div>
          )}
          {briefing.review && (
            <div className="local-briefing-fact">
              <dt>Pending review</dt>
              <dd>
                <Link
                  href={
                    briefing.review.runId
                      ? `/runs/${briefing.review.runId}`
                      : `/quests/${briefing.review.questId}`
                  }
                >
                  {briefing.review.questTitle}
                </Link>
                <span>{briefing.review.label}</span>
              </dd>
            </div>
          )}
          {briefing.nextAction && (
            <div className="local-briefing-fact">
              <dt>Next action</dt>
              <dd>
                <Link href={briefing.nextAction.href}>
                  {briefing.nextAction.label}
                </Link>
              </dd>
            </div>
          )}
        </dl>
      ) : (
        <div className="panel local-briefing-empty" role="status">
          <strong>No local briefing yet</strong>
          <span>
            Save a project checkpoint or add actionable work to see factual
            links here.
          </span>
        </div>
      )}
    </section>
  );
}
