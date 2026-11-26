"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import {
  workspaceLabel,
  type ProjectEvent,
  type ProjectView,
} from "../lib/workspace";
import {
  field,
  useWorkspaceWrite,
  workspaceWrite,
  WorkspaceForm,
} from "./workspace-form";

function eventText({ type, payload }: ProjectEvent) {
  const text = (value: unknown, fallback: string) =>
    typeof value === "string" && value ? value : fallback;
  const change = (value: unknown) =>
    value && typeof value === "object"
      ? (value as { from?: unknown; to?: unknown })
      : {};
  const title = text(change(payload.title).to ?? payload.title, "Untitled");
  const nextStatus = change(payload.status).to;

  switch (type) {
    case "project_resumed":
      return "Resumed the project.";
    case "project_restored":
      return `Restored the project to ${workspaceLabel(text(payload.to, "idea"))}.`;
    case "project_state_changed":
      return `Changed project state from ${workspaceLabel(text(payload.from, "unknown"))} to ${workspaceLabel(text(payload.to, "unknown"))}.`;
    case "project_updated":
      return "Edited project details.";
    case "quest_created":
      return `Created quest “${title}”.`;
    case "quest_moved_out":
      return `Moved quest “${title}” out of this project.`;
    case "quest_moved_in":
      return `Moved quest “${title}” into this project.`;
    case "quest_updated":
      if (
        typeof nextStatus === "string" &&
        nextStatus !== change(payload.status).from
      ) {
        return `Moved “${title}” to ${workspaceLabel(nextStatus)}.`;
      }
      return `Edited quest “${title}”.`;
    case "milestone_created":
      return `Added milestone “${title}”.`;
    case "milestone_updated": {
      const { from, to } = change(payload.completed);
      if (from !== to)
        return `${to ? "Completed" : "Reopened"} milestone “${title}”.`;
      return `Edited milestone “${title}”.`;
    }
    case "library_linked":
      return `Linked Library item “${text(payload.itemTitle, "Saved item")}”${payload.destinationKind === "quest" ? " to a quest" : ""}.`;
    case "library_unlinked":
      return `Removed the reference to “${text(payload.itemTitle, "Saved item")}”${payload.destinationKind === "quest" ? " from a quest" : ""}.`;
    case "quest_converted_from_library":
      return `Made quest “${text(payload.questTitle, "Untitled")}” from “${text(payload.itemTitle, "Saved item")}”.`;
    case "simulation_queued":
      return `Queued a simulation for “${title}”.`;
    case "simulation_completed":
      return `Simulation for “${title}” is ready to review.`;
    case "simulation_failed":
      return `Simulation for “${title}” failed.`;
    case "simulation_cancelled":
      return `Cancelled the simulation for “${title}”.`;
    case "simulation_accepted":
      return `Accepted the simulated result for “${title}”.`;
    case "simulation_discarded":
      return `Discarded the simulated result for “${title}”.`;
    case "run_queued":
      return `Queued an agent run for “${title}”.`;
    case "run_completed":
      return `The result for “${title}” is ready to review.`;
    case "run_failed":
      return `The agent run for “${title}” failed.`;
    case "run_blocked":
      return `The agent run for “${title}” is blocked.`;
    case "run_cancelled":
      return `Cancelled the agent run for “${title}”.`;
    case "run_accepted":
      return `Accepted the result for “${title}”.`;
    case "run_discarded":
      return `Discarded the result for “${title}”.`;
    case "checkpoint_saved":
      return "Saved a checkpoint.";
    default:
      return "Recorded project activity.";
  }
}

const eventDate = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeZone: "UTC",
});

export function ProjectResume({ view }: { view: ProjectView }) {
  const { project, events, quests } = view;
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setOpener(null), []);
  const router = useRouter();
  const mutation = useWorkspaceWrite();
  const checkpoint = project.checkpoint;
  const next = view.nextQuestId
    ? (quests.find((quest) => quest.id === view.nextQuestId) ?? null)
    : null;
  const endpoint = `/api/projects/${project.id}`;
  return (
    <section
      id="resume"
      className="workspace-panel workspace-resume"
      aria-labelledby="resume-heading"
    >
      <div className="workspace-heading">
        <h2 id="resume-heading">Resume</h2>
        {project.state !== "archived" && (
          <div className="workspace-actions">
            <button
              className="secondary-button"
              type="button"
              onClick={(event) => setOpener(event.currentTarget)}
            >
              {checkpoint ? "Edit checkpoint" : "Save checkpoint"}
            </button>
            {project.state === "paused" && (
              <button
                className="primary-button"
                type="button"
                disabled={mutation.pending}
                onClick={() =>
                  void mutation.save(async () => {
                    await workspaceWrite(endpoint, "PATCH", {
                      action: "resume",
                      version: project.version,
                    });
                    router.refresh();
                  })
                }
              >
                Resume project
              </button>
            )}
          </div>
        )}
      </div>
      {mutation.error && (
        <p className="workspace-notice" role="alert">
          {mutation.error}
        </p>
      )}
      {!checkpoint && events.length === 0 && <p>No previous session yet</p>}
      {checkpoint && (
        <dl className="resume-checkpoint">
          {checkpoint.lastDecision && (
            <div>
              <dt>Last decision</dt>
              <dd>{checkpoint.lastDecision}</dd>
            </div>
          )}
          {checkpoint.nextAction && (
            <div>
              <dt>Next action</dt>
              <dd>{checkpoint.nextAction}</dd>
            </div>
          )}
        </dl>
      )}
      {next && project.state !== "archived" && (
        <div className="resume-next">
          <h3>Next actionable quest</h3>
          <Link href={`/quests/${next.id}`}>{next.title}</Link>
          <span className="workspace-state">{workspaceLabel(next.status)}</span>
        </div>
      )}
      {events.length > 0 && (
        <>
          <h3>Recent activity</h3>
          <ol className="resume-events">
            {events.map((event) => (
              <li key={event.id}>
                <span>
                  {eventText(event)}{" "}
                  {event.type === "run_accepted" &&
                    typeof event.payload.runId === "string" && (
                      <Link href={`/runs/${event.payload.runId}`}>
                        Open accepted result
                      </Link>
                    )}
                </span>
                <time dateTime={event.createdAt}>
                  {eventDate.format(new Date(event.createdAt))}
                </time>
              </li>
            ))}
          </ol>
        </>
      )}
      {opener && (
        <WorkspaceForm
          title="Project checkpoint"
          opener={opener}
          onClose={close}
          submitLabel="Save checkpoint"
          onSubmit={async (values) => {
            const lastDecision = field(values, "lastDecision");
            const nextAction = field(values, "nextAction");
            if (!lastDecision.trim() && !nextAction.trim())
              throw new Error("Enter a last decision or a next action.");
            await workspaceWrite(endpoint, "PATCH", {
              version: project.version,
              checkpoint: { lastDecision, nextAction },
            });
            router.refresh();
          }}
        >
          <label>
            Last decision
            <textarea
              name="lastDecision"
              defaultValue={checkpoint?.lastDecision}
              rows={3}
              maxLength={10000}
            />
          </label>
          <label>
            Next action
            <textarea
              name="nextAction"
              defaultValue={checkpoint?.nextAction}
              rows={3}
              maxLength={10000}
            />
          </label>
        </WorkspaceForm>
      )}
    </section>
  );
}
