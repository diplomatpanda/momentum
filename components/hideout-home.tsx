"use client";

import Link from "next/link";
import { useCamp } from "./camp";
import { CampNavigation } from "./camp-navigation";
import { Avatar, CampIcon } from "./art";
import { ScreenHeading } from "./screens";
import type {
  HideoutProjectContinuity,
  HideoutQuest,
  HideoutView,
} from "../lib/hideout";
import type { AgentProfile } from "../lib/crew";
import { runStatusLabel } from "../lib/runs";
import { workspaceLabel } from "../lib/workspace";
import { LocalBriefing } from "./local-briefing";
import { ConnectionSuggestion } from "./connection-suggestion";

export function HideoutHome({
  view,
  crew,
}: {
  view: HideoutView | null;
  crew: AgentProfile[] | null;
}) {
  const { openCapture, openWorkshop } = useCamp();
  return (
    <>
      <ScreenHeading title="Hideout" />
      <CampNavigation onOpenWorkshop={openWorkshop} />
      <QuickActions />
      {!view ? (
        <section
          className="section-block"
          aria-labelledby="hideout-unavailable"
        >
          <div className="empty-note" role="status">
            <strong id="hideout-unavailable">Workspace unavailable</strong>
            <span>Reload to try again.</span>
          </div>
        </section>
      ) : (
        <div className="home-grid">
          <div className="home-main">
            <NextQuest quest={view.next} onCapture={openCapture} />
            <MovementEntry />
            <LocalBriefing briefing={view.briefing} />
            {view.continuity && (
              <ProjectContinuity continuity={view.continuity} />
            )}
            <AttentionItems items={view.attention} />
            {view.connectionSuggestion && (
              <ConnectionSuggestion
                key={view.connectionSuggestion.id}
                suggestion={view.connectionSuggestion}
              />
            )}
            {!view.connectionSuggestion && view.suggestion && (
              <LibrarySuggestion suggestion={view.suggestion} />
            )}
          </div>
          <aside className="home-rail">
            <CrewSummary crew={crew} />
            {view.trail && <MilestoneTrail trail={view.trail} />}
          </aside>
        </div>
      )}
    </>
  );
}

function QuickActions() {
  return (
    <details className="hideout-quick-actions">
      <summary>Quick actions</summary>
      <div className="hideout-quick-actions-list">
        <Link className="secondary-button" href="/movement/review">
          Start reviewing
        </Link>
        <Link className="secondary-button" href="/capture?type=review">
          Capture for review
        </Link>
        <Link className="secondary-button" href="/install">
          Install on Android
        </Link>
      </div>
    </details>
  );
}

function MovementEntry() {
  return (
    <section
      className="section-block movement-entry"
      aria-labelledby="movement-entry-title"
    >
      <div className="section-title">
        <h2 id="movement-entry-title">
          <CampIcon name="spark" /> Movement
        </h2>
        <div className="movement-entry-actions">
          <Link href="/movement">
            Open guide <span aria-hidden="true">›</span>
          </Link>
          <Link href="/movement?mode=briefing">
            Draft briefing <span aria-hidden="true">›</span>
          </Link>
        </div>
      </div>
      <p>
        Ask a grounded question from selected project checkpoints or Library
        facts.
      </p>
    </section>
  );
}

const continuityDate = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeZone: "UTC",
});

function ProjectContinuity({
  continuity,
}: {
  continuity: HideoutProjectContinuity;
}) {
  return (
    <section
      className="section-block"
      aria-labelledby="project-continuity-title"
    >
      <div className="section-title">
        <h2 id="project-continuity-title">Continue a project</h2>
        <span className="project-state">
          {workspaceLabel(continuity.projectState)}
        </span>
      </div>
      <article className="panel project-continuity-card">
        <p className="eyebrow">Project continuity</p>
        <h3>
          <Link href={`/quests/projects/${continuity.projectId}`}>
            {continuity.projectName}
          </Link>
        </h3>
        <p className="tiny-note">{continuity.selectionReason}</p>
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
                <dt>Next action</dt>
                <dd>{continuity.checkpoint.nextAction}</dd>
              </div>
            )}
          </dl>
        ) : (
          <p className="tiny-note">No checkpoint saved.</p>
        )}
        {continuity.nextQuest && (
          <p>
            Next quest:{" "}
            <Link href={`/quests/${continuity.nextQuest.id}`}>
              {continuity.nextQuest.title}
            </Link>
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
        <Link
          className="secondary-button"
          href={`/quests/projects/${continuity.projectId}`}
        >
          Open project
        </Link>
      </article>
    </section>
  );
}

function NextQuest({
  quest,
  onCapture,
}: {
  quest: HideoutQuest | null;
  onCapture: () => void;
}) {
  return (
    <section className="section-block" aria-labelledby="next-quest-title">
      <div className="section-title">
        <h2 id="next-quest-title">
          <CampIcon name="flag" /> Next quest
        </h2>
        <Link href="/quests">
          All quests <span aria-hidden="true">›</span>
        </Link>
        <Link href="/quests#weekly-shortlist">
          Weekly list <span aria-hidden="true">›</span>
        </Link>
      </div>
      {quest ? (
        <article className="next-quest-card">
          <div>
            <div className="eyebrow">
              {quest.projectName ?? "Standalone quest"}
            </div>
            <h3>{quest.title}</h3>
            <p>
              {quest.estimateMinutes
                ? quest.estimateMinutes + " minutes · "
                : ""}
              {workspaceLabel(quest.status)}
            </p>
          </div>
          <Link className="primary-button" href={"/quests/" + quest.id}>
            Resume
          </Link>
        </article>
      ) : (
        <article className="next-quest-card empty-state">
          <div>
            <h3>No quest to resume</h3>
            <p>Capture an idea or create a project to begin.</p>
          </div>
          <div className="dialog-actions">
            <button
              className="primary-button"
              type="button"
              onClick={onCapture}
            >
              Capture an idea
            </button>
            <Link className="secondary-button" href="/quests?new=project">
              Create project
            </Link>
          </div>
        </article>
      )}
    </section>
  );
}

function AttentionItems({ items }: { items: HideoutQuest[] }) {
  return (
    <section className="section-block" aria-labelledby="at-camp-title">
      <div className="section-title">
        <h2 id="at-camp-title">
          <CampIcon name="spark" /> At camp
        </h2>
        <div className="section-title-actions">
          <span className="attention-pill">
            {items.length > 0
              ? `${items.length} ${items.length === 1 ? "item" : "items"}`
              : "All clear"}
          </span>
          <Link href="/runs">
            Runs <span aria-hidden="true">›</span>
          </Link>
        </div>
      </div>
      {items.length ? (
        <div className="activity-grid">
          {items.map((item) => (
            <Link
              className="activity-card"
              href={
                item.attentionRun
                  ? "/runs/" + item.attentionRun.id
                  : "/quests/" + item.id
              }
              key={item.id}
            >
              <div className="activity-top">
                <div>
                  <h3>{item.title}</h3>
                  <p>
                    {item.attentionRun?.reason ??
                      item.blockedReason ??
                      item.projectName ??
                      "Standalone quest"}
                  </p>
                </div>
              </div>
              <span className="status-pill">
                {item.attentionRun?.kind === "approval"
                  ? "Demo approval"
                  : item.attentionRun?.kind === "review"
                    ? "Review run"
                    : item.attentionRun?.kind === "blocked"
                      ? "Blocked run"
                      : item.status === "review"
                        ? "Review"
                        : item.blockedReason
                          ? "Blocked"
                          : workspaceLabel(item.status)}
              </span>
            </Link>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function CrewSummary({ crew }: { crew: AgentProfile[] | null }) {
  return (
    <section className="panel crew-summary">
      <div className="section-title">
        <h2>
          <CampIcon name="crew" /> Crew
        </h2>
        <Link href="/crew">
          Visit <span aria-hidden="true">›</span>
        </Link>
      </div>
      {!crew && <p>Crew unavailable.</p>}
      {crew && !crew.some((agent) => agent.enabled) && (
        <p>No companions enabled.</p>
      )}
      {crew
        ?.filter((agent) => agent.enabled)
        .map(({ id, templateId, name, role, currentRun, connectionStatus }) => (
          <div className="crew-row" key={id}>
            <Avatar agent={templateId} size="sm" />
            <div>
              <strong>
                <Link href={`/crew/${id}`}>{name}</Link>
              </strong>
              <span>{role}</span>
            </div>
            {currentRun ? (
              <Link className="status-pill" href={`/runs/${currentRun.id}`}>
                {runStatusLabel(currentRun.status)}
              </Link>
            ) : (
              <span className="status-pill">
                {connectionStatus === "available"
                  ? "Runner available"
                  : "Disconnected"}
              </span>
            )}
          </div>
        ))}
    </section>
  );
}

function MilestoneTrail({
  trail,
}: {
  trail: NonNullable<HideoutView["trail"]>;
}) {
  const completed = trail.milestones.filter(
    (milestone) => milestone.completed,
  ).length;
  const next = trail.milestones.find((milestone) => !milestone.completed);
  return (
    <section className="panel journey-card">
      <div className="journey-heading">
        <h2>
          <CampIcon name="journey" /> Milestones
        </h2>
        <span className="journey-count">
          {completed} of {trail.milestones.length} complete
        </span>
      </div>
      <Link
        className="journey-project"
        href={`/quests/projects/${trail.projectId}`}
      >
        {trail.projectName}
      </Link>
      {trail.milestones.length > 0 && (
        <div className="journey-bars hideout-progress" aria-hidden="true">
          {trail.milestones.map((milestone) => (
            <span
              data-completed={milestone.completed ? "true" : undefined}
              data-next={milestone.id === next?.id ? "true" : undefined}
              key={milestone.id}
            />
          ))}
        </div>
      )}
      <p>
        {next
          ? `Next: ${next.title}`
          : trail.milestones.length
            ? "All milestones complete"
            : "No milestones yet"}
      </p>
    </section>
  );
}

function LibrarySuggestion({
  suggestion,
}: {
  suggestion: NonNullable<HideoutView["suggestion"]>;
}) {
  return (
    <details className="library-suggestion">
      <summary>
        <CampIcon name="library" />
        <strong>From the Library</strong>
        <span className="suggestion-count">
          {suggestion.reason === "linked"
            ? "Linked to this project"
            : "Recently captured"}
        </span>
      </summary>
      <Link className="suggestion-detail" href={"/library/" + suggestion.id}>
        {suggestion.title}
        <span>
          Open <span aria-hidden="true">›</span>
        </span>
      </Link>
    </details>
  );
}
