"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import {
  workspaceLabel,
  type Project,
  type ProjectEvent,
  type ProjectOverview,
} from "../lib/workspace";
import {
  field,
  useWorkspaceWrite,
  workspaceWrite,
  WorkspaceForm,
  WorkspaceWriteError,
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
    case "quest_prerequisite_added":
      return `Added a prerequisite for “${title}”.`;
    case "quest_prerequisite_removed":
      return `Removed a prerequisite from “${title}”.`;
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

const checkpointSourcePattern =
  /\s*\[\[source:([0-9a-f-]{36})\|([\s\S]*)\]\]$/i;

function checkpointAction(value: string) {
  const match = checkpointSourcePattern.exec(value);
  if (!match) return { text: value, sourceId: "", passage: "" };
  let passage = "";
  try {
    passage = decodeURIComponent(match[2]);
  } catch {
    passage = match[2];
  }
  return {
    text: value.slice(0, match.index).trimEnd(),
    sourceId: match[1],
    passage,
  };
}

function checkpointActionWithSource(
  text: string,
  sourceId: string,
  passage: string,
) {
  const cleanText = text.trim();
  const cleanPassage = passage.trim();
  return cleanText && sourceId && cleanPassage
    ? cleanText +
        "\n[[source:" +
        sourceId +
        "|" +
        encodeURIComponent(cleanPassage) +
        "]]"
    : cleanText;
}

const greetingPreferenceKey = "momentum:mute-companion-greeting";

function subscribeGreetingPreference(onChange: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === greetingPreferenceKey || event.key === null) onChange();
  }

  window.addEventListener("storage", onStorage);
  window.addEventListener(greetingPreferenceKey, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(greetingPreferenceKey, onChange);
  };
}

function greetingMuted() {
  try {
    return window.localStorage.getItem(greetingPreferenceKey) === "1";
  } catch {
    return false;
  }
}

function CompanionGreeting() {
  const savedMute = useSyncExternalStore(
    subscribeGreetingPreference,
    greetingMuted,
    () => false,
  );
  const [temporaryMute, setTemporaryMute] = useState<boolean | null>(null);
  const muted = temporaryMute ?? savedMute;

  function toggleMute() {
    try {
      window.localStorage.setItem(greetingPreferenceKey, muted ? "0" : "1");
      window.dispatchEvent(new Event(greetingPreferenceKey));
      setTemporaryMute(null);
    } catch {
      setTemporaryMute(!muted);
    }
  }

  return (
    <div className="resume-welcome">
      {!muted && <p>Welcome back. Here’s where you left off.</p>}
      <button className="secondary-button" type="button" onClick={toggleMute}>
        {muted ? "Unmute companion greeting" : "Mute companion greeting"}
      </button>
    </div>
  );
}

export function ProjectResume({ view }: { view: ProjectOverview }) {
  const {
    project,
    quests,
    events,
    eventsSinceCheckpoint,
    activityCursor,
    nextQuest,
    resumeQuest,
    activeRun,
    pendingReview,
    linkedSources,
  } = view;
  const [edit, setEdit] = useState<{
    opener: HTMLElement;
    project: Project;
  } | null>(null);
  const [pauseOpener, setPauseOpener] = useState<HTMLElement | null>(null);
  const [pauseConflict, setPauseConflict] = useState<Project | null>(null);
  const [conflict, setConflict] = useState<Project | null>(null);
  const [resumedVersion, setResumedVersion] = useState<number | null>(null);
  const [checkpointArchive, setCheckpointArchive] = useState<ProjectEvent[]>(
    [],
  );
  const [checkpointCursor, setCheckpointCursor] = useState<{
    at: string;
    id: string;
  } | null>(null);
  const [checkpointArchiveLoading, setCheckpointArchiveLoading] =
    useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = edit?.opener;
  const close = useCallback(() => {
    setEdit(null);
    setConflict(null);
    if (opener && !opener.isConnected)
      requestAnimationFrame(() => heading.current?.focus());
  }, [opener]);
  const closePause = useCallback(() => {
    setPauseOpener(null);
    setPauseConflict(null);
  }, []);
  const router = useRouter();
  const mutation = useWorkspaceWrite();
  const checkpoint = project.checkpoint;
  const currentAction = checkpointAction(checkpoint?.nextAction ?? "");
  const previousCheckpoints = events.filter(
    (event) =>
      event.type === "checkpoint_saved" &&
      event.createdAt !== checkpoint?.savedAt,
  );
  const activeSources = (linkedSources ?? []).filter(
    (source) => source.status === "active",
  );
  const hasHistory = checkpoint !== null || events.length > 0;
  const resumedHere =
    project.state === "active" && resumedVersion === project.version;
  const endpoint = `/api/projects/${project.id}`;
  const latest =
    conflict && (project.version > conflict.version ? project : conflict);
  async function loadCheckpointArchive(cursor?: { at: string; id: string }) {
    setCheckpointArchiveLoading(true);
    try {
      const query = cursor
        ? "?checkpointAt=" +
          encodeURIComponent(cursor.at) +
          "&checkpointId=" +
          encodeURIComponent(cursor.id)
        : "?checkpointHistory=1";
      const response = await fetch(endpoint + query, { cache: "no-store" });
      const body = (await response.json()) as {
        items?: ProjectEvent[];
        nextCursor?: { at: string; id: string } | null;
      };
      if (!response.ok) throw new Error("Checkpoint history is unavailable.");
      setCheckpointArchive((current) =>
        cursor ? [...current, ...(body.items ?? [])] : (body.items ?? []),
      );
      setCheckpointCursor(body.nextCursor ?? null);
    } finally {
      setCheckpointArchiveLoading(false);
    }
  }
  return (
    <section
      id="resume"
      className="workspace-panel workspace-resume"
      aria-labelledby="resume-heading"
    >
      <div className="workspace-heading">
        <h2 id="resume-heading" tabIndex={-1} ref={heading}>
          Resume
        </h2>
        {project.state !== "archived" && (
          <div className="workspace-actions">
            <button
              className="secondary-button"
              type="button"
              onClick={(event) =>
                setEdit({ opener: event.currentTarget, project })
              }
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
                    const result: { project: Project } = await workspaceWrite(
                      endpoint,
                      "PATCH",
                      {
                        action: "resume",
                        version: project.version,
                      },
                    );
                    setResumedVersion(result.project.version);
                    heading.current?.focus();
                    router.refresh();
                  })
                }
              >
                Resume project
              </button>
            )}
            {project.state !== "paused" && project.state !== "done" && (
              <button
                className="secondary-button"
                type="button"
                onClick={(event) => setPauseOpener(event.currentTarget)}
              >
                Pause project
              </button>
            )}
          </div>
        )}
      </div>
      {project.state !== "archived" && nextQuest && (
        <div className="resume-next">
          <h3>Suggested from the quest queue</h3>
          <Link className="primary-button" href={`/tasks/${nextQuest.id}`}>
            Continue {nextQuest.title}
          </Link>
          <span className="workspace-state">
            {workspaceLabel(nextQuest.status)}
          </span>
        </div>
      )}
      <p className={resumedHere ? "form-note" : "sr-only"} role="status">
        {resumedHere ? "Project is now active." : ""}
      </p>
      {mutation.error && (
        <p className="workspace-notice" role="alert">
          {mutation.error}
        </p>
      )}
      {project.state !== "archived" && hasHistory && <CompanionGreeting />}
      {!checkpoint && (
        <p>
          {events.length === 0
            ? "No previous session yet"
            : "No checkpoint saved."}
        </p>
      )}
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
              <dt>Your saved next action</dt>
              <dd>
                {currentAction.text}
                {resumeQuest && (
                  <>
                    {" "}
                    <Link href={`/tasks/${resumeQuest.id}`}>
                      Open linked task
                    </Link>
                  </>
                )}
                {currentAction.sourceId && currentAction.passage && (
                  <>
                    {" "}
                    <Link
                      href={
                        "/library/" +
                        currentAction.sourceId +
                        "?passage=" +
                        encodeURIComponent(currentAction.passage)
                      }
                    >
                      Open linked note passage
                    </Link>
                  </>
                )}
              </dd>
            </div>
          )}
        </dl>
      )}
      {(checkpoint !== null || previousCheckpoints.length > 0) && (
        <details className="workspace-history">
          <summary>Earlier checkpoints</summary>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void loadCheckpointArchive()}
            disabled={checkpointArchiveLoading}
          >
            {checkpointArchiveLoading
              ? "Loading checkpoint archive…"
              : "Load full checkpoint archive"}
          </button>
          <ol>
            {(checkpointArchive.length
              ? checkpointArchive
              : previousCheckpoints
            ).map((event) => (
              <li key={event.id}>
                <time dateTime={event.createdAt}>
                  {eventDate.format(new Date(event.createdAt))}
                </time>
                {typeof event.payload.nextAction === "string" &&
                  event.payload.nextAction && (
                    <span>
                      {" · "}
                      {checkpointAction(String(event.payload.nextAction)).text}
                    </span>
                  )}
              </li>
            ))}
          </ol>
          {checkpointArchive.length > 0 && checkpointCursor && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => void loadCheckpointArchive(checkpointCursor)}
              disabled={checkpointArchiveLoading}
            >
              Load older checkpoints
            </button>
          )}
        </details>
      )}
      {project.state !== "archived" && (
        <div className="resume-next">
          {resumeQuest && (
            <>
              <h3>Intended quest</h3>
              <Link href={`/tasks/${resumeQuest.id}`}>{resumeQuest.title}</Link>
              <span className="workspace-state">
                {resumeQuest.reason ?? workspaceLabel(resumeQuest.status)}
              </span>
            </>
          )}
          {!nextQuest && (
            <>
              <h3>Suggested from the quest queue</h3>
              <p>No actionable quest right now.</p>
            </>
          )}
        </div>
      )}
      {project.state !== "archived" &&
        hasHistory &&
        activeSources.length > 0 && (
          <div className="resume-sources">
            <h3>Linked sources</h3>
            <ul>
              {activeSources.map((source) => (
                <li key={source.id}>
                  <Link href={`/library/${source.id}`}>{source.title}</Link>
                </li>
              ))}
            </ul>
          </div>
        )}
      {events.length > 0 && (
        <>
          <h3 id="project-activity">Recent activity</h3>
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
      {pendingReview && (
        <section
          className="workspace-review-shortcut"
          aria-labelledby="project-review-heading"
        >
          <div>
            <h3 id="project-review-heading">Needs review</h3>
            <p>
              {pendingReview.questTitle} ·{" "}
              {pendingReview.status === "completed"
                ? "result ready"
                : "approval needed"}
            </p>
          </div>
          <Link
            className="secondary-button"
            href={`/runs/${pendingReview.runId}`}
          >
            Open full review
          </Link>
        </section>
      )}
      {project.state === "paused" && activeRun && (
        <section
          className="workspace-review-shortcut"
          aria-labelledby="project-active-run-heading"
        >
          <div>
            <h3 id="project-active-run-heading">Run still active</h3>
            <p>
              {activeRun.questTitle} · {activeRun.status}
            </p>
          </div>
          <Link className="secondary-button" href={`/runs/${activeRun.runId}`}>
            Monitor run
          </Link>
        </section>
      )}
      {pauseOpener && (
        <WorkspaceForm
          title="Pause project"
          opener={pauseOpener}
          onClose={closePause}
          submitLabel={pauseConflict ? "Pause latest version" : "Pause project"}
          submitDisabled={pauseConflict?.state === "archived"}
          onSubmit={async (values) => {
            const selected = field(values, "resumeQuestId");
            const lastDecision = field(values, "lastDecision");
            const nextAction = checkpointActionWithSource(
              field(values, "nextAction"),
              field(values, "checkpointSourceId"),
              field(values, "checkpointSourcePassage"),
            );
            try {
              await workspaceWrite(endpoint, "PATCH", {
                version: pauseConflict?.version ?? project.version,
                state: "paused",
                resumeQuestId: selected || null,
                ...(lastDecision.trim() || nextAction.trim()
                  ? { checkpoint: { lastDecision, nextAction } }
                  : {}),
              });
            } catch (error) {
              if (
                error instanceof WorkspaceWriteError &&
                error.status === 409
              ) {
                const current = (error.body as { project?: Project } | null)
                  ?.project;
                if (current?.id === project.id) setPauseConflict(current);
              }
              throw error;
            }
            router.refresh();
          }}
        >
          {activeRun && (
            <p>
              {activeRun.questTitle} can continue while this project is paused.{" "}
              <Link href={`/runs/${activeRun.runId}`}>Monitor run</Link>
            </p>
          )}
          {pauseConflict && (
            <div className="workspace-notice">
              <p>Latest project state: {workspaceLabel(pauseConflict.state)}</p>
              <p>
                Saved decision:{" "}
                {pauseConflict.checkpoint?.lastDecision || "None"}
              </p>
              <p>
                Saved next action:{" "}
                {pauseConflict.checkpoint?.nextAction || "None"}
              </p>
            </div>
          )}
          <IntendedQuestField
            quests={quests}
            selected={project.resumeQuestId}
          />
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
      {eventsSinceCheckpoint.length > 0 && (
        <ProjectActivity
          key={eventsSinceCheckpoint.map(({ id }) => id).join(",")}
          projectId={project.id}
          initialEvents={eventsSinceCheckpoint}
          initialCursor={activityCursor}
        />
      )}
      {edit && (
        <WorkspaceForm
          title="Project checkpoint"
          opener={edit.opener}
          onClose={close}
          submitDisabled={latest?.state === "archived"}
          submitLabel={latest ? "Save my checkpoint" : "Save checkpoint"}
          onSubmit={async (values) => {
            const lastDecision = field(values, "lastDecision");
            const nextAction = field(values, "nextAction");
            const resumeQuestId = field(values, "resumeQuestId") || null;
            if (
              !lastDecision.trim() &&
              !nextAction.trim() &&
              !resumeQuestId &&
              !project.resumeQuestId
            )
              throw new Error(
                "Enter a decision, a next action, or choose a quest.",
              );
            try {
              await workspaceWrite(endpoint, "PATCH", {
                version: latest?.version ?? edit.project.version,
                resumeQuestId,
                ...(lastDecision.trim() || nextAction.trim()
                  ? { checkpoint: { lastDecision, nextAction } }
                  : {}),
              });
            } catch (error) {
              if (
                error instanceof WorkspaceWriteError &&
                error.status === 409
              ) {
                const body = error.body as { project?: Project } | null;
                if (body?.project?.id === project.id) setConflict(body.project);
              }
              throw error;
            }
            router.refresh();
          }}
        >
          <label>
            Last decision
            <textarea
              name="lastDecision"
              defaultValue={edit.project.checkpoint?.lastDecision}
              rows={3}
              maxLength={10000}
            />
          </label>
          <label>
            Next action
            <textarea
              name="nextAction"
              defaultValue={
                checkpointAction(edit.project.checkpoint?.nextAction ?? "").text
              }
              rows={3}
              maxLength={10000}
            />
          </label>
          <label>
            Link next action to note
            <select
              name="checkpointSourceId"
              defaultValue={
                checkpointAction(edit.project.checkpoint?.nextAction ?? "")
                  .sourceId
              }
            >
              <option value="">No linked note</option>
              {activeSources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Exact note passage
            <textarea
              name="checkpointSourcePassage"
              rows={3}
              defaultValue={
                checkpointAction(edit.project.checkpoint?.nextAction ?? "")
                  .passage
              }
              placeholder="Paste the exact passage this action refers to"
            />
          </label>
          <IntendedQuestField
            quests={quests}
            selected={edit.project.resumeQuestId}
          />
          {latest && (
            <section aria-labelledby="latest-checkpoint-heading">
              <h3 id="latest-checkpoint-heading">Latest saved checkpoint</h3>
              <dl className="resume-checkpoint">
                <div>
                  <dt>Last decision</dt>
                  <dd>
                    {latest.checkpoint?.lastDecision || "No decision saved."}
                  </dd>
                </div>
                <div>
                  <dt>Next action</dt>
                  <dd>{latest.checkpoint?.nextAction || "No action saved."}</dd>
                </div>
              </dl>
              {latest.state === "archived" && (
                <>
                  <p>Restore the project before saving your checkpoint.</p>
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={(event) => {
                      event.currentTarget.form
                        ?.querySelector("textarea")
                        ?.focus();
                      router.refresh();
                    }}
                  >
                    Check project state
                  </button>
                </>
              )}
            </section>
          )}
        </WorkspaceForm>
      )}
    </section>
  );
}

function IntendedQuestField({
  quests,
  selected,
}: {
  quests: ProjectOverview["quests"];
  selected: string | null;
}) {
  return (
    <label>
      Intended quest
      <select name="resumeQuestId" defaultValue={selected ?? ""}>
        <option value="">No intended quest</option>
        {selected && !quests.some((quest) => quest.id === selected) && (
          <option value={selected}>Keep the previously selected quest</option>
        )}
        {quests
          .filter((quest) => quest.status !== "done" || quest.id === selected)
          .map((quest) => (
            <option key={quest.id} value={quest.id}>
              {quest.title}
            </option>
          ))}
      </select>
    </label>
  );
}

function ProjectActivity({
  projectId,
  initialEvents,
  initialCursor,
}: {
  projectId: string;
  initialEvents: ProjectEvent[];
  initialCursor: ProjectOverview["activityCursor"];
}) {
  const [events, setEvents] = useState(initialEvents);
  const [cursor, setCursor] = useState(initialCursor);
  const mutation = useWorkspaceWrite();
  return (
    <>
      <h3>Since you left off</h3>
      <ol className="resume-events">
        {events.map((event) => (
          <li key={event.id}>
            <span>{eventText(event)}</span>
            <time dateTime={event.createdAt}>
              {eventDate.format(new Date(event.createdAt))}
            </time>
          </li>
        ))}
      </ol>
      {cursor && (
        <button
          className="secondary-button"
          type="button"
          disabled={mutation.pending}
          onClick={() =>
            void mutation.save(async () => {
              const params = new URLSearchParams({
                activityAt: cursor.at,
                activityId: cursor.id,
              });
              const response = await fetch(
                `/api/projects/${projectId}?${params}`,
                { cache: "no-store" },
              );
              if (!response.ok)
                throw new Error("Project activity is unavailable.");
              const next = (await response.json()) as Pick<
                ProjectOverview,
                "eventsSinceCheckpoint" | "activityCursor"
              >;
              setEvents((current) => [
                ...current,
                ...next.eventsSinceCheckpoint,
              ]);
              setCursor(next.activityCursor);
            })
          }
        >
          More activity
        </button>
      )}
      {mutation.error && <p role="alert">{mutation.error}</p>}
    </>
  );
}
