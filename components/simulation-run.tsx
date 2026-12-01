"use client";

import Link from "next/link";
import { Bot } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Dialog, requestId } from "./camp";
import { RunArtifact } from "./run-artifact";
import { CURSOR_HARNESS } from "../lib/harness";
import { autoAssignmentMode } from "../lib/assignment-matching";
import {
  runStatusLabel,
  type Assignment,
  type AssignmentOptions,
  type RunPreflight,
  type RunDetail,
  type RunScenario,
} from "../lib/runs";

type RunDetailPayload = RunDetail;
type AgentOption = AssignmentOptions["agents"][number];
type CapabilityId = Assignment["capabilityIds"][number];
type AssignmentValues = Pick<
  Assignment,
  | "agentId"
  | "goal"
  | "includeQuestNotes"
  | "items"
  | "scenario"
  | "harnessId"
  | "priorArtifactMode"
> & {
  context?: NonNullable<Assignment["context"]>;
};

export type QuestSimulationAssignmentProps = {
  questId: string;
  disabledReason?: string;
  liveAvailable?: boolean;
  label?: string;
  iconOnly?: boolean;
  onSaved?: (runId: string, companionName?: string) => void;
};

export type CrewSimulationAssignmentProps = {
  agentId: string;
  quests: { id: string; title: string; version: number; fit?: string[] }[];
};

const capabilityNames: Record<string, string> = {
  write_draft: "Draft writing",
  read_library: "Read selected library items",
  inspect_workspace: "Inspect workspace context",
  summarize: "Summarize findings",
};

function capabilityLabel(id: string) {
  return capabilityNames[id] ?? id.replaceAll("_", " ");
}

const recoveryActionText = {
  wait_for_cleanup:
    "Reconnect the runner so it can confirm cleanup. Retry will be available after cleanup is confirmed.",
  wait_for_worker: "Wait for the worker to reconnect before retrying.",
  retry: "Review the assignment and confirm a new attempt when youâ€™re ready.",
  open_quest: "Open the task to see its latest attempt.",
};

function defaultCapabilities(agent: AgentOption, selectedItemCount: number) {
  const defaults: CapabilityId[] = agent.capabilityIds.includes("write_draft")
    ? ["write_draft"]
    : [];
  if (selectedItemCount > 0 && agent.capabilityIds.includes("read_library")) {
    defaults.push("read_library");
  }
  return defaults;
}

class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: "no-store", ...init });
  const body = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  if (!response.ok) {
    throw new ApiRequestError(
      body?.error || "The run service could not respond.",
      response.status,
    );
  }
  return body as T;
}

function DemoBadge() {
  return <span className="simulation-demo-badge">Simulated demo</span>;
}

function AssignmentPreflightDetails({
  preflight,
}: {
  preflight: RunPreflight;
}) {
  const { companion, harness, limits, approvals, scope } = preflight;
  const assignmentContext = scope.assignmentContext;
  const contextLabels = [
    scope.questNotes !== null ? "task notes" : null,
    assignmentContext?.selection.quest && assignmentContext.quest
      ? "quest context"
      : null,
    assignmentContext?.selection.project && assignmentContext.project
      ? "project context"
      : null,
  ].filter(Boolean);

  return (
    <>
      <dl className="simulation-preflight-summary">
        <div>
          <dt>Runner</dt>
          <dd>
            {harness.name}
            {preflight.adapter.model ? ` Â· ${preflight.adapter.model}` : ""}
            {preflight.adapter.version
              ? ` Â· v${preflight.adapter.version}`
              : ""}
          </dd>
        </div>
        <div>
          <dt>Companion</dt>
          <dd>
            {companion.name} Â· {companion.role} Â· v{companion.version}
          </dd>
        </div>
        {harness.id === "opencode-go" && (
          <div>
            <dt>Destination</dt>
            <dd>
              OpenCode Go receives the prompt, selected context, and any Library
              search excerpts.
            </dd>
          </div>
        )}
        <div>
          <dt>Input limits</dt>
          <dd>
            {limits.estimatedBytes.toLocaleString()} of{" "}
            {limits.maxBytes.toLocaleString()} bytes Â· {scope.items.length} of{" "}
            {limits.maxItems} Library items
          </dd>
        </div>
        <div>
          <dt>Context</dt>
          <dd>
            {contextLabels.length ? contextLabels.join(" · ") : "Task only"}
          </dd>
        </div>
        <div>
          <dt>Approval</dt>
          <dd>
            {approvals.scenario
              ? "Simulated approval checkpoint and owner review"
              : "Owner review before the task is done"}
          </dd>
        </div>
      </dl>
      <div className="simulation-context-preview">
        <strong>Goal</strong>
        <pre>{scope.goal}</pre>
        <strong>Companion instructions</strong>
        <pre>{companion.instructions}</pre>
        {(scope.workflowPrompt ?? scope.assignmentPrompt) && (
          <details>
            <summary>Task delegation prompt</summary>
            <pre>{(scope.workflowPrompt ?? scope.assignmentPrompt)?.body}</pre>
          </details>
        )}
        {companion.specialties.length > 0 && (
          <p className="simulation-muted">
            Specialties Â· {companion.specialties.join(", ")}
          </p>
        )}
        {scope.revisionNote && (
          <div>
            <strong>Revision feedback</strong>
            <pre>{scope.revisionNote}</pre>
          </div>
        )}
        {scope.priorArtifact && (
          <div>
            <strong>
              Previous draft context · {scope.priorArtifact.runId}
            </strong>
            <pre>{scope.priorArtifact.body}</pre>
          </div>
        )}
        {scope.questNotes !== null && (
          <div>
            <strong>Quest notes Â· v{preflight.quest.version}</strong>
            <pre>{scope.questNotes || "Empty"}</pre>
          </div>
        )}
        {assignmentContext?.selection.quest && assignmentContext.quest && (
          <div>
            <strong>
              Quest context · {assignmentContext.quest.title} · v
              {assignmentContext.quest.version}
            </strong>
            <pre>{assignmentContext.quest.notes || "No quest notes"}</pre>
          </div>
        )}
        {assignmentContext?.selection.project && assignmentContext.project && (
          <div>
            <strong>
              Project context · {assignmentContext.project.name} · v
              {assignmentContext.project.version}
            </strong>
            <pre>
              {assignmentContext.project.description ||
                "No project description"}
            </pre>
            {assignmentContext.project.checkpoint && (
              <>
                <strong>Latest checkpoint</strong>
                <pre>{assignmentContext.project.checkpoint.lastDecision}</pre>
                <pre>{assignmentContext.project.checkpoint.nextAction}</pre>
              </>
            )}
          </div>
        )}
        {scope.crewAssets?.map((asset) => (
          <div key={`${asset.kind}-${asset.id}-${asset.version}`}>
            <strong>
              {asset.kind} asset · {asset.name} · v{asset.version}
            </strong>
            {asset.body && <pre>{asset.body}</pre>}
          </div>
        ))}
        {scope.items.map((item) => (
          <div key={item.id}>
            <strong>
              {item.title} Â· v{item.version}
            </strong>
            <pre>{item.body}</pre>
          </div>
        ))}
      </div>
    </>
  );
}

function AssignmentDialog({
  opener,
  onClose,
  initialQuestId,
  initialAgentId,
  quests,
  initialAssignment,
  initialFeedback,
  requiredFeedback = false,
  commandRunId,
  commandVersion,
  commandAction,
  onConflict,
  onSaved,
}: {
  opener: HTMLElement | null;
  onClose: () => void;
  initialQuestId?: string;
  initialAgentId?: string;
  quests?: { id: string; title: string; version: number; fit?: string[] }[];
  initialAssignment?: Partial<AssignmentValues>;
  initialFeedback?: string;
  requiredFeedback?: boolean;
  commandRunId?: string;
  commandVersion?: number;
  commandAction?: "revise" | "retry";
  onSaved?: (runId: string, companionName?: string) => void;
  onConflict?: (
    message: string,
    previousControl: HTMLElement | null,
  ) => Promise<void>;
}) {
  const router = useRouter();
  const freshAssignment = !commandAction && !initialAssignment;
  const [questId, setQuestId] = useState(initialQuestId ?? "");
  const [options, setOptions] = useState<AssignmentOptions | null>(null);
  const [agentId, setAgentId] = useState(
    initialAssignment?.agentId ??
      initialAgentId ??
      (freshAssignment ? "auto" : ""),
  );
  const [goal, setGoal] = useState(initialAssignment?.goal ?? "");
  const goalEdited = useRef(Boolean(initialAssignment?.goal));
  const [includeQuestNotes, setIncludeQuestNotes] = useState(
    initialAssignment?.includeQuestNotes ?? true,
  );
  const [contextSelectionOverride, setContextSelection] = useState<NonNullable<
    Assignment["context"]
  > | null>(initialAssignment?.context ?? null);
  const [itemIds, setItemIds] = useState<string[]>(
    initialAssignment?.items?.map((item) => item.id) ?? [],
  );
  const [scenario, setScenario] = useState<RunScenario>(
    initialAssignment?.scenario ?? "draft",
  );
  const [harnessId, setHarnessId] = useState(
    initialAssignment?.harnessId ?? "mock",
  );
  const [feedback, setFeedback] = useState(initialFeedback ?? "");
  const [priorArtifactMode, setPriorArtifactMode] = useState<
    "full" | "excerpt" | "omit"
  >(
    initialAssignment?.priorArtifactMode ??
      (requiredFeedback ? "full" : "omit"),
  );
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [preflight, setPreflight] = useState<RunPreflight | null>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const pendingRef = useRef(false);
  const optionsRequest = useRef<{
    sequence: number;
    controller: AbortController;
  } | null>(null);
  const requestKey = useRef<{
    signature: string;
    id: string;
    confirmed?: Omit<Assignment, "requestId">;
  } | null>(null);

  const loadOptions = useCallback(
    async (nextQuestId: string) => {
      optionsRequest.current?.controller.abort();
      if (!nextQuestId) {
        optionsRequest.current = null;
        setOptions(null);
        setLoadingOptions(false);
        return;
      }
      const sequence = (optionsRequest.current?.sequence ?? 0) + 1;
      const controller = new AbortController();
      optionsRequest.current = { sequence, controller };
      setLoadingOptions(true);
      setError("");
      try {
        const result = await apiJson<{ options: AssignmentOptions }>(
          `/api/quests/${encodeURIComponent(nextQuestId)}/runs`,
          { signal: controller.signal },
        );
        if (optionsRequest.current?.sequence !== sequence) return;
        setOptions(result.options);
        setItemIds((current) =>
          current.filter((id) =>
            result.options.items.some((item) => item.id === id),
          ),
        );
        setAgentId((current) =>
          (freshAssignment && current === "auto") ||
          result.options.agents.some((agent) => agent.id === current)
            ? current
            : freshAssignment
              ? "auto"
              : (result.options.agents[0]?.id ?? ""),
        );
        if (freshAssignment && !goalEdited.current) {
          setGoal(result.options.quest.title);
        }
      } catch (failure) {
        if (failure instanceof DOMException && failure.name === "AbortError") {
          return;
        }
        setError(
          failure instanceof Error
            ? failure.message
            : "Could not load assignment options.",
        );
      } finally {
        if (optionsRequest.current?.sequence === sequence) {
          setLoadingOptions(false);
        }
      }
    },
    [freshAssignment],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (initialQuestId) void loadOptions(initialQuestId);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      optionsRequest.current?.controller.abort();
    };
  }, [initialQuestId, loadOptions]);

  useEffect(() => {
    if (preflight) reviewHeading.current?.focus();
  }, [preflight]);

  const cursorStatus = options?.harnesses.find(
    (harness) => harness.id === CURSOR_HARNESS.id && !harness.available,
  );
  const selectedAgent = options?.agents.find((agent) => agent.id === agentId);
  const [routingFit, setRoutingFit] = useState<{
    key: string;
    name: string;
    specialties: string[];
    unavailable: string | null;
  } | null>(null);
  const autoSelected = freshAssignment && agentId === "auto";
  const autoMode =
    autoSelected && options
      ? autoAssignmentMode(options.agents, options.harnesses)
      : null;
  const effectiveHarnessId = freshAssignment
    ? selectedAgent?.defaultHarnessId
    : harnessId;
  const selectedHarness = options?.harnesses.find(
    (harness) => harness.id === effectiveHarnessId,
  );
  const fitKey =
    autoSelected && autoMode && options ? options.quest.id + "|" + goal : "";
  const fitId = options?.quest.id;
  useEffect(() => {
    if (!fitKey || !fitId) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/quests/" + fitId + "/agent-fit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ goal }),
          signal: controller.signal,
        });
        if (response.ok) {
          const fit = await response.json();
          if (!controller.signal.aborted)
            setRoutingFit({ ...fit, key: fitKey });
        }
      } catch {}
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [fitKey, fitId, goal]);
  const selectedItems =
    options?.items.filter((item) => itemIds.includes(item.id)) ?? [];
  const contextAvailability = options?.context ?? initialAssignment?.context;
  const contextSelection = contextSelectionOverride ??
    options?.context ?? {
      quest: false,
      project: false,
    };
  const hasContextControls = Boolean(contextAvailability);
  const selectedContext = hasContextControls
    ? {
        quest: Boolean(contextAvailability?.quest && contextSelection.quest),
        project: Boolean(
          contextAvailability?.project && contextSelection.project,
        ),
      }
    : undefined;
  const capabilityIds =
    selectedAgent && selectedHarness
      ? defaultCapabilities(selectedAgent, selectedItems.length).filter((id) =>
          selectedHarness.capabilities.includes(id),
        )
      : [];
  const hasWriteDraft = capabilityIds.includes("write_draft");
  const hasLibraryAccess =
    !selectedItems.length || capabilityIds.includes("read_library");
  const effectiveScenario = selectedHarness?.features.simulatedApproval
    ? scenario
    : "draft";
  const supportsScenario =
    effectiveScenario !== "approval" ||
    selectedHarness?.features.simulatedApproval;
  const canSubmit = Boolean(
    !loadingOptions &&
    options?.workerAvailable &&
    !(freshAssignment && options?.disabledReason) &&
    options.quest.id &&
    (autoSelected
      ? autoMode
      : selectedAgent &&
        hasWriteDraft &&
        hasLibraryAccess &&
        selectedHarness?.available &&
        supportsScenario) &&
    goal.trim() &&
    (!requiredFeedback || feedback.trim()),
  );

  function toggleItem(id: string) {
    setItemIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : current.length < 5
          ? [...current, id]
          : current,
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!options || !canSubmit || pending || pendingRef.current) return;
    const selectedItemVersions = options.items
      .filter((item) => itemIds.includes(item.id))
      .map((item) => ({ id: item.id, version: item.version }));
    const assignmentBody: Omit<Assignment, "requestId"> | null =
      selectedAgent && selectedHarness
        ? {
            questVersion: options.quest.version,
            agentId: selectedAgent.id,
            agentVersion: selectedAgent.version,
            goal: goal.trim(),
            includeQuestNotes,
            ...(selectedContext ? { context: selectedContext } : {}),
            items: selectedItemVersions,
            scenario: effectiveScenario,
            capabilityIds,
            harnessId: selectedHarness.id,
            ...(requiredFeedback && options.priorDraftAvailable
              ? { priorArtifactMode }
              : {}),
          }
        : null;
    const preflightBody = autoMode
      ? {
          selection: "auto",
          executionMode: autoMode,
          questVersion: options.quest.version,
          goal: goal.trim(),
          includeQuestNotes,
          ...(selectedContext ? { context: selectedContext } : {}),
          items: selectedItemVersions,
        }
      : assignmentBody;
    if (!preflightBody) return;
    pendingRef.current = true;
    setPending(true);
    setError("");
    const signature = JSON.stringify({
      path: commandRunId
        ? `/api/runs/${commandRunId}/commands`
        : `/api/quests/${options.quest.id}/runs`,
      body: preflightBody,
      action: commandAction ?? "assign",
      version: commandVersion,
      note: requiredFeedback ? feedback.trim() : undefined,
    });
    const attempt =
      requestKey.current?.signature === signature
        ? requestKey.current
        : { signature, id: requestId() };
    requestKey.current = attempt;
    try {
      let confirmedAssignment = freshAssignment ? attempt.confirmed : undefined;
      if (!confirmedAssignment) {
        const result = preflight
          ? { preflight, assignment: undefined }
          : await apiJson<{ preflight: RunPreflight; assignment?: Assignment }>(
              `/api/quests/${encodeURIComponent(options.quest.id)}/runs/preflight`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  ...preflightBody,
                  requestId: attempt.id,
                  ...(commandRunId && commandAction
                    ? {
                        runId: commandRunId,
                        action: commandAction,
                        version: commandVersion,
                        ...(requiredFeedback ? { note: feedback.trim() } : {}),
                      }
                    : {}),
                }),
              },
            );
        const resolvedAssignment = autoSelected
          ? result.assignment
          : assignmentBody;
        if (!resolvedAssignment)
          throw new Error("The assignment could not be resolved.");
        confirmedAssignment = {
          ...resolvedAssignment,
          preflightFingerprint: result.preflight.fingerprint,
        };
        // Preserve the chosen companion and fingerprint if the enqueue reply is lost.
        // Every assignment pauses at this review step, including fresh runs, so
        // the owner can inspect the exact scope before anything is queued.
        if (!preflight) {
          if (freshAssignment) attempt.confirmed = confirmedAssignment;
          setPreflight(result.preflight);
          return;
        }
      }
      const result = await apiJson<{ run: { id: string } }>(
        commandRunId
          ? `/api/runs/${encodeURIComponent(commandRunId)}/commands`
          : `/api/quests/${encodeURIComponent(options.quest.id)}/runs`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            commandRunId
              ? {
                  requestId: attempt.id,
                  version: commandVersion,
                  action: commandAction,
                  ...(requiredFeedback ? { note: feedback.trim() } : {}),
                  assignment: confirmedAssignment,
                }
              : { ...confirmedAssignment, requestId: attempt.id },
          ),
        },
      );
      const savedRunId = result.run?.id ?? commandRunId ?? "";
      const chosenCompanion =
        options.agents.find(
          (agent) => agent.id === confirmedAssignment?.agentId,
        )?.name ?? selectedAgent?.name;
      onClose();
      if (onSaved) onSaved(savedRunId, chosenCompanion);
      else
        router.push(
          `/runs/${encodeURIComponent(result.run?.id ?? commandRunId ?? "")}`,
        );
    } catch (failure) {
      if (failure instanceof ApiRequestError && failure.status === 409) {
        if (commandRunId && onConflict) {
          onClose();
          await onConflict(failure.message, opener);
          return;
        }
        if (freshAssignment) requestKey.current = null;
        setPreflight(null);
        await loadOptions(options.quest.id);
        setError(failure.message);
        return;
      }
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not complete the assignment request.",
      );
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  return (
    <Dialog
      title={
        requiredFeedback
          ? selectedHarness?.simulated === false
            ? "Revise result"
            : "Revise simulation"
          : options?.harnesses.some(
                (harness) => harness.available && !harness.simulated,
              )
            ? "Assign task"
            : "Assign simulation"
      }
      opener={opener}
      onClose={onClose}
      wide
      initialFocus={quests ? 'select[aria-label="Task"]' : undefined}
    >
      <form className="simulation-form" onSubmit={submit}>
        {(selectedHarness?.simulated || autoMode === "simulated") && (
          <div className="simulation-form-intro">
            <DemoBadge />
            <p>
              {autoSelected
                ? "Auto will use a simulated local run."
                : "This is a simulated local run."}
            </p>
          </div>
        )}
        {!preflight && quests && !options && (
          <label className="simulation-field">
            Task
            <select
              aria-label="Task"
              value={questId}
              onChange={(event) => {
                setQuestId(event.target.value);
                goalEdited.current = false;
                setGoal("");
                setOptions(null);
                void loadOptions(event.target.value);
              }}
            >
              <option value="">Choose a task</option>
              {quests.map((quest) => (
                <option key={quest.id} value={quest.id}>
                  {quest.title}
                  {quest.fit?.length ? " · " + quest.fit.join(", ") : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        {loadingOptions && (
          <p className="simulation-muted" role="status">
            Loading optionsâ€¦
          </p>
        )}
        {!preflight && options && (
          <>
            <div className="simulation-option-banner">
              <strong>{options.quest.title}</strong>
            </div>
            {!options.workerAvailable && (
              <p className="simulation-notice" role="status">
                Worker unavailable:{" "}
                {options.unavailableReason || "runs are paused"}.
              </p>
            )}
            {freshAssignment && options.disabledReason && (
              <p className="simulation-notice" role="status">
                {options.disabledReason}{" "}
                <Link href={"/tasks/" + options.quest.id}>
                  Open task and prerequisites
                </Link>
              </p>
            )}
            {!freshAssignment && (
              <label className="simulation-field">
                Execution harness
                <select
                  aria-label="Execution harness"
                  value={cursorStatus?.id === harnessId ? "" : harnessId}
                  onChange={(event) => {
                    const nextId = event.target.value;
                    setHarnessId(nextId);
                    const next = options.harnesses.find(
                      (harness) => harness.id === nextId,
                    );
                    if (
                      !next?.features.simulatedApproval &&
                      scenario === "approval"
                    ) {
                      setScenario("draft");
                    }
                  }}
                >
                  {cursorStatus?.id === harnessId && (
                    <option disabled value="">
                      Choose an available harness
                    </option>
                  )}
                  {options.harnesses
                    .filter((harness) => harness !== cursorStatus)
                    .map((harness) => (
                      <option
                        key={harness.id}
                        value={harness.id}
                        disabled={!harness.available}
                      >
                        {harness.name}
                        {harness.available
                          ? harness.model
                            ? ` Â· ${harness.model}`
                            : ""
                          : " Â· unavailable"}
                      </option>
                    ))}
                </select>
                {selectedHarness &&
                  selectedHarness !== cursorStatus &&
                  !selectedHarness.available && (
                    <span className="simulation-muted" role="status">
                      {selectedHarness.reason ?? "This harness is unavailable."}
                    </span>
                  )}
              </label>
            )}
            {freshAssignment &&
              options.workerAvailable &&
              selectedHarness &&
              !selectedHarness.available && (
                <p className="simulation-notice" role="status">
                  {selectedHarness.reason ?? "This harness is unavailable."}
                </p>
              )}
            {freshAssignment &&
              options.workerAvailable &&
              selectedAgent &&
              !selectedHarness && (
                <p className="simulation-notice" role="status">
                  This companion&apos;s default harness is unavailable.
                </p>
              )}
            {!freshAssignment && cursorStatus?.reason && (
              <details className="simulation-muted">
                <summary>Runner diagnostics</summary>
                <p>{cursorStatus.reason}</p>
              </details>
            )}
            <label className="simulation-field">
              Goal
              <textarea
                id="simulation-goal"
                autoFocus={Boolean(options)}
                disabled={pending}
                value={goal}
                onChange={(event) => {
                  goalEdited.current = true;
                  setGoal(event.target.value);
                }}
                rows={3}
                required
                placeholder="Describe the result this run should draft"
              />
            </label>
            {requiredFeedback && (
              <label className="simulation-field">
                Required feedback
                <textarea
                  value={feedback}
                  onChange={(event) => setFeedback(event.target.value)}
                  rows={3}
                  required
                  placeholder="What should change in the next draft?"
                />
              </label>
            )}
            {requiredFeedback && options?.priorDraftAvailable && (
              <fieldset className="simulation-fieldset">
                <legend>Previous draft context</legend>
                <label className="simulation-check">
                  <input
                    type="radio"
                    name="prior-artifact"
                    checked={priorArtifactMode === "full"}
                    onChange={() => setPriorArtifactMode("full")}
                  />{" "}
                  Full previous draft
                </label>
                <label className="simulation-check">
                  <input
                    type="radio"
                    name="prior-artifact"
                    checked={priorArtifactMode === "excerpt"}
                    onChange={() => setPriorArtifactMode("excerpt")}
                  />{" "}
                  First 4,000 characters
                </label>
                <label className="simulation-check">
                  <input
                    type="radio"
                    name="prior-artifact"
                    checked={priorArtifactMode === "omit"}
                    onChange={() => setPriorArtifactMode("omit")}
                  />{" "}
                  Omit previous draft
                </label>
                <p className="simulation-muted">
                  The previous draft remains available in the earlier attempt.
                </p>
              </fieldset>
            )}
            <fieldset className="simulation-fieldset simulation-context-selection">
              <legend>Context</legend>
              <p className="simulation-muted">
                The task and goal are always included. Choose notes, parent
                context, and optional Library references for this assignment.
              </p>
              <label className="simulation-check">
                <input
                  type="checkbox"
                  checked={includeQuestNotes}
                  onChange={(event) =>
                    setIncludeQuestNotes(event.target.checked)
                  }
                />{" "}
                Include task notes
              </label>
              {contextAvailability?.quest && (
                <label className="simulation-check">
                  <input
                    type="checkbox"
                    checked={contextSelection.quest}
                    onChange={(event) =>
                      setContextSelection(() => ({
                        ...contextSelection,
                        quest: event.target.checked,
                      }))
                    }
                  />{" "}
                  Include parent quest context
                </label>
              )}
              {contextAvailability?.project && (
                <label className="simulation-check">
                  <input
                    type="checkbox"
                    checked={contextSelection.project}
                    onChange={(event) =>
                      setContextSelection(() => ({
                        ...contextSelection,
                        project: event.target.checked,
                      }))
                    }
                  />{" "}
                  Include project context
                </label>
              )}
              {includeQuestNotes && options.quest.notes && (
                <div className="simulation-context-preview">
                  <strong>Task notes included exactly as saved</strong>
                  <pre>{options.quest.notes}</pre>
                </div>
              )}
            </fieldset>
            <fieldset className="simulation-fieldset">
              <legend>
                Library context <span>(optional Â· up to 5)</span>
              </legend>
              {options.items.length ? (
                options.items.map((item) => (
                  <label className="simulation-check" key={item.id}>
                    <input
                      type="checkbox"
                      checked={itemIds.includes(item.id)}
                      onChange={() => toggleItem(item.id)}
                      disabled={
                        !itemIds.includes(item.id) && itemIds.length >= 5
                      }
                    />{" "}
                    <span>{item.title}</span>
                  </label>
                ))
              ) : (
                <p className="simulation-muted">
                  No library context available.
                </p>
              )}
              {selectedItems.length > 0 && (
                <details className="simulation-context-preview">
                  <summary>
                    Selected library context Â· {selectedItems.length}/5
                  </summary>
                  {selectedItems.map((item) => (
                    <div key={item.id}>
                      <span>{item.title}</span>
                      <pre>{item.body}</pre>
                    </div>
                  ))}
                </details>
              )}
            </fieldset>
            <label className="simulation-field">
              Companion
              <select
                aria-label="Companion"
                value={agentId}
                disabled={pending}
                onChange={(event) => setAgentId(event.target.value)}
              >
                {freshAssignment ? (
                  <option value="auto">Auto</option>
                ) : (
                  <option value="">Choose a companion</option>
                )}
                {options.agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name} · v{agent.version}
                  </option>
                ))}
              </select>
            </label>
            {fitKey && routingFit?.key === fitKey && (
              <p className="form-note" role="status">
                Auto recommends {routingFit.name}
                {routingFit.specialties?.length
                  ? " · " + routingFit.specialties.join(", ")
                  : " · available for this task"}
                .{" "}
                {routingFit.unavailable && (
                  <>
                    {routingFit.unavailable} is unavailable for this execution
                    mode.
                  </>
                )}
              </p>
            )}
            {autoSelected && options.workerAvailable && !autoMode && (
              <p className="simulation-notice" role="status">
                No available companion can write a draft.
              </p>
            )}
            {!freshAssignment &&
              selectedHarness?.features.simulatedApproval && (
                <label className="simulation-field">
                  Scenario
                  <select
                    aria-label="Scenario"
                    value={scenario}
                    onChange={(event) =>
                      setScenario(event.target.value as "draft" | "approval")
                    }
                  >
                    <option value="draft">Draft only</option>
                    <option value="approval">Draft + simulated approval</option>
                  </select>
                </label>
              )}
            {!hasLibraryAccess && (
              <p className="simulation-notice" role="status">
                Choose a companion with Library access or clear the selected
                items.
              </p>
            )}
            {!supportsScenario && (
              <p className="simulation-notice" role="status">
                This harness does not support the selected approval scenario.
              </p>
            )}
          </>
        )}
        {preflight && (
          <section
            className="simulation-preflight"
            aria-labelledby="assignment-review-title"
          >
            <h3 id="assignment-review-title" ref={reviewHeading} tabIndex={-1}>
              Review assignment
            </h3>
            <AssignmentPreflightDetails preflight={preflight} />
          </section>
        )}
        {error && (
          <p className="simulation-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={onClose}
            disabled={pending}
          >
            Cancel
          </button>
          {preflight && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setPreflight(null);
                setError("");
                requestAnimationFrame(() => previewButton.current?.focus());
              }}
              disabled={pending}
            >
              Edit assignment
            </button>
          )}
          <button
            type="submit"
            ref={previewButton}
            className="primary-button"
            disabled={pending || !canSubmit}
          >
            {freshAssignment
              ? pending
                ? preflight
                  ? "Starting…"
                  : "Checking assignment…"
                : preflight
                  ? "Start"
                  : "Review assignment"
              : pending
                ? preflight
                  ? "Assigning…"
                  : "Checking assignment…"
                : !preflight
                  ? "Review assignment"
                  : requiredFeedback
                    ? "Start revision"
                    : selectedHarness?.simulated === false
                      ? "Start execution"
                      : "Start simulated run"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function QuestSimulationAssignment({
  questId,
  disabledReason,
  liveAvailable = false,
  label,
  iconOnly = false,
  onSaved,
}: QuestSimulationAssignmentProps) {
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [successMessage, setSuccessMessage] = useState("");
  const [startedRun, setStartedRun] = useState("");
  return (
    <>
      <button
        type="button"
        className="secondary-button simulation-assign-button"
        disabled={Boolean(disabledReason)}
        aria-label={iconOnly ? label : undefined}
        title={iconOnly ? (disabledReason ?? label) : undefined}
        onClick={(event) => setOpener(event.currentTarget)}
      >
        {iconOnly ? (
          <Bot size={17} aria-hidden="true" />
        ) : (
          (label ?? (liveAvailable ? "Assign task" : "Assign simulation"))
        )}
      </button>
      {successMessage && (
        <span className="simulation-success-note" role="status">
          {successMessage}{" "}
          {startedRun && <Link href={"/runs/" + startedRun}>Open run</Link>}
        </span>
      )}
      {disabledReason && !iconOnly && (
        <span className="simulation-disabled-note">{disabledReason}</span>
      )}
      {opener && (
        <AssignmentDialog
          opener={opener}
          onClose={() => setOpener(null)}
          initialQuestId={questId}
          onSaved={
            onSaved
              ? (runId, companionName) => {
                  setStartedRun(runId);
                  setSuccessMessage(
                    companionName
                      ? "Started with " + companionName + "."
                      : "Assignment started.",
                  );
                  onSaved(runId, companionName);
                }
              : undefined
          }
        />
      )}
    </>
  );
}

export function CrewSimulationAssignment({
  agentId,
  quests,
}: CrewSimulationAssignmentProps) {
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  return (
    <>
      <button
        type="button"
        className="secondary-button simulation-assign-button"
        disabled={!quests.length}
        onClick={(event) => setOpener(event.currentTarget)}
      >
        Assign to task
      </button>
      {!quests.length && (
        <span className="simulation-disabled-note">
          No ready tasks available.
        </span>
      )}
      {opener && (
        <AssignmentDialog
          opener={opener}
          onClose={() => setOpener(null)}
          initialAgentId={agentId}
          quests={quests}
        />
      )}
    </>
  );
}

function eventText(event: RunDetailPayload["events"][number]) {
  const { message, detail, reason, inputTokens, outputTokens } = event.payload;
  const description = message ?? detail ?? reason;
  if (typeof description === "string") return description;
  if (typeof inputTokens === "number" && typeof outputTokens === "number") {
    return `${inputTokens} input tokens Â· ${outputTokens} output tokens`;
  }
  return null;
}

function PassageDifference({
  before,
  after,
}: {
  before: string;
  after: string;
}) {
  const prior = before.split(/(\s+)/u),
    next = after.split(/(\s+)/u);
  let start = 0,
    end = 0;
  while (
    start < prior.length &&
    start < next.length &&
    prior[start] === next[start]
  )
    start++;
  while (
    end < prior.length - start &&
    end < next.length - start &&
    prior[prior.length - end - 1] === next[next.length - end - 1]
  )
    end++;
  return (
    <pre className="simulation-artifact">
      {next.slice(0, start).join("")}
      <del>{prior.slice(start, prior.length - end).join("")}</del>{" "}
      <ins>{next.slice(start, next.length - end).join("")}</ins>
      {end > 0 ? next.slice(-end).join("") : ""}
    </pre>
  );
}

function ActionButton({
  label,
  onClick,
  disabled = false,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="secondary-button"
      onClick={onClick}
      disabled={disabled}
    >
      {label}
    </button>
  );
}

export function SimulationRun({
  list,
  runId,
  onReviewed,
}: {
  runId: string;
  onReviewed?: () => void;
  list?: string;
}) {
  const nextQueue = new URLSearchParams(list);
  nextQueue.set("lane", "review");
  nextQueue.set("next", "1");
  if (nextQueue.get("status") !== "completed") nextQueue.delete("status");
  const nextDraft = (
    <Link prefetch={false} href={"/runs?" + nextQueue}>
      Open next waiting draft
    </Link>
  );
  const router = useRouter();
  const inline = Boolean(onReviewed);
  const localId = useId();
  const publishChange = useCallback(() => {
    if (onReviewed) onReviewed();
    else router.refresh();
  }, [onReviewed, router]);
  const [payload, setPayload] = useState<RunDetailPayload | null>(null);
  const [error, setError] = useState("");
  const [commandNotice, setCommandNotice] = useState("");
  const [statusCheckRequired, setStatusCheckRequired] = useState(false);
  const [pending, setPending] = useState(false);
  const [selectedPassage, setSelectedPassage] = useState("");
  const [revisionOpener, setRevisionOpener] = useState<HTMLElement | null>(
    null,
  );
  const [retryOpener, setRetryOpener] = useState<HTMLElement | null>(null);
  const retryButton = useRef<HTMLElement | null>(null);
  const statusRef = useRef<HTMLSpanElement | null>(null);
  const focusBeforeRefresh = useRef<Element | null>(null);
  const commandPending = useRef(false);
  const mounted = useRef(false);
  const detailRequest = useRef<{
    sequence: number;
    controller: AbortController;
  } | null>(null);

  const load = useCallback(
    async (previousControl?: Element | null, retainedError = "") => {
      detailRequest.current?.controller.abort();
      const sequence = (detailRequest.current?.sequence ?? 0) + 1;
      const controller = new AbortController();
      detailRequest.current = { sequence, controller };
      try {
        const result = await apiJson<RunDetailPayload>(
          `/api/runs/${encodeURIComponent(runId)}`,
          { signal: controller.signal },
        );
        if (!mounted.current || detailRequest.current?.sequence !== sequence)
          return result;
        focusBeforeRefresh.current = previousControl ?? null;
        setPayload(result);
        setError(retainedError);
        return result;
      } catch (failure) {
        if (failure instanceof DOMException && failure.name === "AbortError") {
          return null;
        }
        if (!mounted.current || detailRequest.current?.sequence !== sequence)
          return;
        const readError =
          failure instanceof Error
            ? failure.message
            : "Could not load the run.";
        setError(retainedError ? `${retainedError} ${readError}` : readError);
        return null;
      } finally {
        if (detailRequest.current?.sequence === sequence) {
          detailRequest.current = null;
        }
      }
    },
    [runId],
  );

  useEffect(() => {
    const previousFocus = focusBeforeRefresh.current;
    focusBeforeRefresh.current = null;
    if (
      previousFocus &&
      !previousFocus.isConnected &&
      document.activeElement === document.body
    ) {
      statusRef.current?.focus();
    }
  }, [payload]);

  useEffect(() => {
    mounted.current = true;
    const timer = window.setTimeout(() => void load(), 0);
    return () => {
      mounted.current = false;
      window.clearTimeout(timer);
      detailRequest.current?.controller.abort();
    };
  }, [load]);
  const status = payload?.run.status;
  const reviewState = payload?.run.reviewState;
  const nextAction = payload?.recovery?.nextAction;
  useEffect(() => {
    if (
      onReviewed &&
      status &&
      status !== "awaiting_approval" &&
      !(status === "completed" && reviewState === "pending")
    )
      onReviewed();
  }, [onReviewed, status, reviewState]);
  useEffect(() => {
    if (
      status !== "queued" &&
      status !== "running" &&
      status !== "awaiting_approval" &&
      nextAction !== "wait_for_cleanup" &&
      nextAction !== "wait_for_worker"
    )
      return;
    const refreshVisible = () => {
      if (!document.hidden && !commandPending.current && !detailRequest.current)
        void load();
    };
    const timer = window.setInterval(
      refreshVisible,
      inline || status === "awaiting_approval" ? 15_000 : 1800,
    );
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [inline, load, nextAction, status]);

  const refreshAfterConflict = useCallback(
    async (message: string, previousControl: Element | null) => {
      if (!mounted.current) return;
      setPayload(null);
      setError(message);
      await load(previousControl, message);
    },
    [load],
  );

  const command = useCallback(
    async (action: string, commandNote?: string, assignment?: unknown) => {
      if (!payload || pending || commandPending.current || statusCheckRequired)
        return;
      const focusedAction = document.activeElement;
      commandPending.current = true;
      setPending(true);
      setError("");
      setCommandNotice("");
      setStatusCheckRequired(false);
      try {
        await apiJson(`/api/runs/${encodeURIComponent(runId)}/commands`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requestId: requestId(),
            version: payload.run.version,
            action,
            approvalId: payload.approval?.id,
            note: commandNote,
            assignment,
          }),
        });
        if (!(await load(focusedAction))) {
          setStatusCheckRequired(true);
          setCommandNotice(
            "Request received. Check status to refresh this run.",
          );
        }
        publishChange();
      } catch (failure) {
        if (failure instanceof ApiRequestError && failure.status === 409) {
          await refreshAfterConflict(failure.message, focusedAction);
          publishChange();
          return;
        }
        if (
          failure instanceof ApiRequestError &&
          failure.status >= 400 &&
          failure.status < 500
        ) {
          setError(failure.message);
          return;
        }
        setStatusCheckRequired(true);
        setCommandNotice("Checking run statusâ€¦");
        const confirmed = await load(focusedAction);
        if (confirmed) {
          setStatusCheckRequired(false);
          setCommandNotice("");
          setError("");
          publishChange();
          return;
        }
        setError(
          failure instanceof Error
            ? `${failure.message} We could not confirm the request. Check status before retrying.`
            : "The run command could not be completed.",
        );
      } finally {
        commandPending.current = false;
        setPending(false);
      }
    },
    [
      load,
      payload,
      pending,
      refreshAfterConflict,
      publishChange,
      runId,
      statusCheckRequired,
    ],
  );

  const checkStatus = useCallback(async () => {
    if (pending || commandPending.current) return;
    commandPending.current = true;
    setPending(true);
    setError("");
    setCommandNotice("Checking run statusâ€¦");
    const confirmed = await load(document.activeElement);
    commandPending.current = false;
    setPending(false);
    if (confirmed) {
      setStatusCheckRequired(false);
      setCommandNotice("");
      publishChange();
    } else {
      setError("Run status could not be confirmed. Try checking again.");
    }
  }, [load, pending, publishChange]);

  const assignment = useMemo<Partial<AssignmentValues> | undefined>(() => {
    const scope = payload?.run.scope;
    if (!scope) return undefined;
    return {
      agentId: payload.run.agentId,
      goal: scope.goal,
      includeQuestNotes: scope.questNotes !== null,
      context: scope.assignmentContext?.selection,
      items: scope.items.map(({ id, version }) => ({ id, version })),
      scenario: payload.run.scenario,
      harnessId: payload.run.harnessId,
      priorArtifactMode: "full" as const,
    };
  }, [payload]);

  const runLink = inline && (
    <Link href={`/runs/${encodeURIComponent(runId)}`}>View run</Link>
  );
  if (error && !payload)
    return (
      <section className="simulation-run-panel">
        <p className="simulation-error" role="alert">
          {error}
        </p>
        {runLink}
        <ActionButton
          label="Try again"
          onClick={() => void load(document.activeElement)}
          disabled={pending}
        />
      </section>
    );
  if (!payload)
    return (
      <section className="simulation-run-panel">
        <p className="simulation-muted" role="status">
          Loading runâ€¦
        </p>
      </section>
    );
  const { run, events, artifact, approval, recovery, comparison, provenance } =
    payload;
  const scope = run.scope;
  const accepted = scope.acceptedPreflight;
  const isReview =
    run.status === "completed" &&
    (!run.reviewState || run.reviewState === "pending");
  const isActive = ["queued", "running", "awaiting_approval"].includes(
    run.status,
  );
  const originalDraftTitle = inline
    ? `${localId}-original`
    : "original-draft-title";
  const revisedDraftTitle = inline
    ? `${localId}-revised`
    : "revised-draft-title";
  const draftTitle = inline ? `${localId}-draft` : "review-draft-title";
  const originalDraft = comparison ? (
    <section aria-labelledby={originalDraftTitle}>
      <h3 id={originalDraftTitle}>Original draft</h3>
      <p className="simulation-muted">
        {comparison.previous.run.companionName} Â·{" "}
        {comparison.previous.run.harnessName}
        {comparison.previous.run.model
          ? ` Â· ${comparison.previous.run.model}`
          : ""}
        {comparison.previous.run.harnessVersion
          ? ` Â· v${comparison.previous.run.harnessVersion}`
          : ""}
        {` Â· ${runStatusLabel("completed", comparison.previous.decision.state)}`}
      </p>
      <RunArtifact
        {...comparison.previous.artifact}
        provenance={comparison.previous.provenance}
        id={comparison.previous.run.id}
      />
    </section>
  ) : null;
  const revisedDraft = comparison ? (
    <section aria-labelledby={revisedDraftTitle}>
      <h3 id={revisedDraftTitle}>Revised draft</h3>
      <p className="simulation-muted">
        {scope.companion?.name ?? run.agentName} Â· {run.harnessName}
        {run.model ? ` Â· ${run.model}` : ""}
        {run.harnessVersion ? ` Â· v${run.harnessVersion}` : ""}
        {` Â· ${runStatusLabel(run.status, run.reviewState)}`}
      </p>
      {artifact ? (
        <RunArtifact {...artifact} provenance={provenance} id={run.id} />
      ) : (
        <p className="simulation-muted">
          A revised draft will appear here when itâ€™s saved.
        </p>
      )}
    </section>
  ) : null;
  const artifactCard =
    artifact || comparison ? (
      <div
        onMouseUp={(event) => {
          const selection = window.getSelection();
          setSelectedPassage(
            selection?.anchorNode &&
              event.currentTarget.contains(selection.anchorNode) &&
              event.currentTarget.contains(selection.focusNode)
              ? selection.toString()
              : "",
          );
        }}
        onKeyUp={(event) => {
          const selection = window.getSelection();
          if (
            selection?.anchorNode &&
            event.currentTarget.contains(selection.anchorNode)
          )
            setSelectedPassage(selection.toString());
        }}
        className={`simulation-run-card simulation-artifact-first${isReview ? " simulation-review-preview" : ""}`}
      >
        <div className="simulation-card-heading">
          <h2 id={draftTitle}>
            {comparison
              ? "Compare revision"
              : isReview
                ? "Draft to review"
                : "Durable artifact"}
          </h2>
          <span className="simulation-readonly">Read-only</span>
        </div>
        {comparison ? (
          isReview ? (
            <>
              <div className="simulation-comparison">{revisedDraft}</div>
              <div className="simulation-context-preview">
                <strong>Owner feedback</strong>
                <pre>{comparison.feedback}</pre>
              </div>
              <details
                className="simulation-context-preview simulation-original-disclosure"
                data-testid="original-draft-disclosure"
              >
                <summary>Original draft</summary>
                {originalDraft}
              </details>
            </>
          ) : (
            <>
              <div className="simulation-context-preview">
                <strong>Owner feedback</strong>
                <pre>{comparison.feedback}</pre>
              </div>
              <div className="simulation-comparison">
                {originalDraft}
                {revisedDraft}
              </div>
            </>
          )
        ) : (
          artifact && (
            <RunArtifact {...artifact} provenance={provenance} id={run.id} />
          )
        )}
        {comparison && artifact && (
          <details>
            <summary>Changed passages</summary>
            <PassageDifference
              before={comparison.previous.artifact.body}
              after={artifact.body}
            />
          </details>
        )}
      </div>
    ) : null;
  const approvalCard = approval && (
    <div className="simulation-run-card simulation-approval-card">
      <div>
        <h2>Approval checkpoint</h2>
        <p>
          <strong>{approval.action}</strong> â†’ {approval.target}
        </p>
        <p className="simulation-muted">
          Approval status: <strong>{approval.status}</strong>
        </p>
        <p className="simulation-muted">
          Exact proposal shown for review; approval changes only this simulated
          run.
        </p>
      </div>
      {approval.status === "pending" && (
        <div className="simulation-actions">
          <ActionButton
            label="Approve"
            onClick={() => void command("approve")}
            disabled={pending || statusCheckRequired}
          />
          <ActionButton
            label="Deny"
            onClick={() => void command("deny")}
            disabled={pending || statusCheckRequired}
          />
        </div>
      )}
    </div>
  );
  const durations = run.startedAt && (
    <p className="simulation-muted">
      Queued for{" "}
      {Math.max(
        0,
        Math.round(
          (Date.parse(run.startedAt) - Date.parse(run.createdAt)) / 1000,
        ),
      )}
      s
      {run.finishedAt && (
        <>
          {" "}
          · Executed for{" "}
          {Math.max(
            0,
            Math.round(
              (Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000,
            ),
          )}
          s
        </>
      )}
    </p>
  );
  const reviewActions = isReview && (
    <div
      className={`simulation-actions simulation-run-actions${inline ? "" : " sticky-decision-bar"}`}
    >
      {statusCheckRequired && (
        <ActionButton
          label="Check status"
          onClick={() => void checkStatus()}
          disabled={pending}
        />
      )}
      <ActionButton
        label={"Accept result · mark " + run.questTitle + " done"}
        onClick={() => void command("accept")}
        disabled={pending || statusCheckRequired}
      />
      <ActionButton
        label={
          selectedPassage
            ? "Request changes to selected passage"
            : "Request changes"
        }
        onClick={() => setRevisionOpener(document.activeElement as HTMLElement)}
        disabled={pending || statusCheckRequired}
      />
      <ActionButton
        label="Discard result"
        onClick={() => void command("discard")}
        disabled={pending || statusCheckRequired}
      />
    </div>
  );
  const revisionDialog = revisionOpener && assignment && (
    <AssignmentDialog
      opener={revisionOpener}
      onClose={() => setRevisionOpener(null)}
      initialQuestId={run.questId}
      initialAgentId={assignment.agentId}
      initialAssignment={assignment}
      requiredFeedback
      initialFeedback={
        selectedPassage
          ? "Regarding this passage:\n“" + selectedPassage + "”\n\n"
          : undefined
      }
      commandRunId={run.id}
      commandVersion={run.version}
      commandAction="revise"
      onConflict={refreshAfterConflict}
      onSaved={onReviewed}
    />
  );
  const notice = commandNotice && (
    <p className="simulation-notice" role="status" aria-live="polite">
      {commandNotice}
    </p>
  );
  const errorMessage = error && (
    <p className="simulation-error" role="alert">
      {error}
    </p>
  );
  const runStatus = (
    <span
      ref={statusRef}
      tabIndex={-1}
      className={`simulation-status simulation-status-${run.status}`}
      role="status"
    >
      {runStatusLabel(run.status, run.reviewState)}
    </span>
  );

  if (inline) {
    return (
      <section className="hideout-run-review" aria-label="Agent run details">
        <div className="hideout-card-links">
          {run.simulated && <DemoBadge />}
          {runStatus}
          {runLink}
          <Link href={`/tasks/${run.questId}`}>View task</Link>
        </div>
        {notice}
        {run.goal && (
          <p className="hideout-work-notes">
            <strong>Goal</strong> {run.goal}
          </p>
        )}
        {isReview && artifactCard}
        {isReview && !artifactCard && (
          <p className="simulation-muted">No saved result is available.</p>
        )}
        {run.status === "awaiting_approval" && approvalCard}
        {run.status === "awaiting_approval" && !approvalCard && (
          <p className="simulation-muted">
            The approval proposal is unavailable.
          </p>
        )}
        {reviewActions}
        {durations}
        {run.reviewState === "accepted" && nextDraft}
        {!isReview && statusCheckRequired && (
          <ActionButton
            label="Check status"
            onClick={() => void checkStatus()}
            disabled={pending}
          />
        )}
        {errorMessage}
        {revisionDialog}
      </section>
    );
  }

  return (
    <section
      className="simulation-run-panel"
      aria-labelledby="simulation-run-title"
    >
      <Link href={`/tasks/${run.questId}`} className="simulation-previous-link">
        Back to task
      </Link>
      <div className="simulation-run-heading">
        <div>
          {run.simulated ? (
            <DemoBadge />
          ) : (
            <span className="simulation-demo-badge">{run.harnessName}</span>
          )}
          <h1 id="simulation-run-title">{run.questTitle || "Agent run"}</h1>
          <p className="simulation-muted">
            {run.agentName
              ? `Assigned to ${run.agentName}`
              : "Companion assignment"}{" "}
            Â· {run.harnessName}
            {run.model ? ` Â· ${run.model}` : ""}
            {run.harnessVersion ? ` Â· v${run.harnessVersion}` : ""} Â· Run{" "}
            {run.id}
          </p>
          <p className="simulation-muted">
            Created{" "}
            <time dateTime={run.createdAt}>
              {new Date(run.createdAt).toLocaleString()}
            </time>
            {run.updatedAt !== run.createdAt && (
              <>
                {" "}
                · Updated{" "}
                <time dateTime={run.updatedAt}>
                  {new Date(run.updatedAt).toLocaleString()}
                </time>
              </>
            )}
          </p>
          {durations}
          {run.previousRunId && (
            <Link
              className="simulation-previous-link"
              href={`/runs/${encodeURIComponent(run.previousRunId)}`}
            >
              Previous run
            </Link>
          )}
        </div>
        {runStatus}
      </div>
      {notice}
      {!isReview && artifactCard}
      {!isReview && (
        <>
          <p className="simulation-disclaimer">
            {run.simulated
              ? "Simulated demo only. This run is inert and cannot call external tools."
              : "Harness execution is restricted to the approved scope and remains subject to review."}
          </p>
          <div className="simulation-actions simulation-run-actions sticky-decision-bar">
            {statusCheckRequired && (
              <ActionButton
                label="Check status"
                onClick={() => void checkStatus()}
                disabled={pending}
              />
            )}
            {isActive && (
              <ActionButton
                label={
                  run.cancellationRequestedAt
                    ? "Cancellation requested"
                    : "Cancel run"
                }
                onClick={() => void command("cancel")}
                disabled={
                  pending ||
                  statusCheckRequired ||
                  Boolean(run.cancellationRequestedAt)
                }
              />
            )}
            {recovery?.nextAction === "retry" && (
              <ActionButton
                label={run.simulated ? "Retry simulation" : "Retry execution"}
                onClick={() => {
                  retryButton.current = document.activeElement as HTMLElement;
                  setRetryOpener(retryButton.current);
                }}
                disabled={pending || statusCheckRequired}
              />
            )}
          </div>
        </>
      )}
      {isReview && artifactCard}
      {run.goal && (
        <div
          className={
            isReview ? "simulation-review-goal" : "simulation-run-card"
          }
        >
          {!isReview && <h2>Goal</h2>}
          {isReview && <strong>Goal</strong>}
          <p>{run.goal}</p>
        </div>
      )}
      {reviewActions}
      {run.reviewState === "accepted" && nextDraft}
      {!payload.workerAvailable && isActive && (
        <p className="simulation-notice" role="status">
          Worker unavailable. Showing the last saved status.
        </p>
      )}
      {recovery && (
        <section
          className="simulation-run-card"
          aria-labelledby="run-recovery-title"
        >
          <h2 id="run-recovery-title">Run stopped</h2>
          <p>{recovery.stopReason}</p>
          <p className="simulation-muted">
            Last confirmed event Â·{" "}
            {recovery.lastConfirmedEvent ? (
              <>
                {recovery.lastConfirmedEvent.type.replaceAll("_", " ")} Â·{" "}
                <time dateTime={recovery.lastConfirmedEvent.createdAt}>
                  {new Date(
                    recovery.lastConfirmedEvent.createdAt,
                  ).toLocaleString()}
                </time>
              </>
            ) : (
              "None recorded"
            )}
          </p>
          <p>{recoveryActionText[recovery.nextAction]}</p>
        </section>
      )}
      {approvalCard}
      <div className="simulation-run-card">
        <details open>
          <summary>
            <strong>Execution events</strong>
          </summary>
          <h2 className="sr-only">Run phases</h2>
          {events.length ? (
            <ol className="simulation-events" aria-live="polite">
              {events.map((event) => {
                const details = eventText(event);
                return (
                  <li key={event.sequence}>
                    <span>{event.type.replaceAll("_", " ")}</span>
                    <time dateTime={event.createdAt}>
                      {new Date(event.createdAt).toLocaleTimeString()}
                    </time>
                    {details && <p>{details}</p>}
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="simulation-muted">No events recorded yet.</p>
          )}
        </details>
      </div>
      {!run.simulated && run.nativeSessionId && (
        <p className="simulation-muted">
          Native session Â· <code>{run.nativeSessionId}</code>
        </p>
      )}
      <details className="simulation-run-card">
        <summary className="simulation-card-heading">
          <h2>Technical details</h2>
          <span className="simulation-readonly">Read-only scope</span>
        </summary>
        <p className="simulation-muted">
          Scenario:{" "}
          {run.scenario === "approval"
            ? "Draft + simulated approval"
            : "Draft only"}
        </p>
        <p className="simulation-muted">
          Capabilities ·{" "}
          {Array.isArray(scope.capabilityIds)
            ? scope.capabilityIds.map(capabilityLabel).join(", ") || "None"
            : "Not recorded"}
        </p>
        {accepted && scope.companion && (
          <details className="simulation-context-preview">
            <summary>Confirmed preflight</summary>
            <dl className="simulation-preflight-summary">
              <div>
                <dt>Companion</dt>
                <dd>
                  {scope.companion.name} Â· {scope.companion.role} Â· v
                  {accepted.agentVersion}
                </dd>
              </div>
              <div>
                <dt>Quest version</dt>
                <dd>{accepted.questVersion}</dd>
              </div>
              <div>
                <dt>Equipped capabilities</dt>
                <dd>
                  {accepted.equippedCapabilityIds
                    .map(capabilityLabel)
                    .join(", ") || "None"}
                </dd>
              </div>
              <div>
                <dt>Input limits</dt>
                <dd>
                  {accepted.limits.estimatedBytes.toLocaleString()} of{" "}
                  {accepted.limits.maxBytes.toLocaleString()} bytes Â·{" "}
                  {scope.items.length} of {accepted.limits.maxItems} Library
                  items
                </dd>
              </div>
            </dl>
            <p className="simulation-muted">
              Session continuation{" "}
              {accepted.harnessFeatures.continuation
                ? "available"
                : "unavailable"}
              . Tool approvals{" "}
              {accepted.harnessFeatures.toolApprovals
                ? "available"
                : "unavailable"}
              .
            </p>
            <strong>Companion instructions</strong>
            <pre>{scope.companion.instructions}</pre>
            {scope.companion.specialties.length > 0 && (
              <p className="simulation-muted">
                Specialties Â· {scope.companion.specialties.join(", ")}
              </p>
            )}
          </details>
        )}
        {scope.questNotes !== null && (
          <div className="simulation-context-preview">
            <strong>Quest notes</strong>
            <pre>{scope.questNotes}</pre>
          </div>
        )}
        {scope.assignmentContext && (
          <div className="simulation-context-preview">
            <strong>Selected parent context</strong>
            <p className="simulation-muted">
              Quest context:{" "}
              {scope.assignmentContext.selection.quest ? "included" : "omitted"}
              {" · "}
              Project context:{" "}
              {scope.assignmentContext.selection.project
                ? "included"
                : "omitted"}
            </p>
            {scope.assignmentContext.quest && (
              <div>
                <strong>
                  Quest · {scope.assignmentContext.quest.title} · v
                  {scope.assignmentContext.quest.version}
                </strong>
                <pre>
                  {scope.assignmentContext.quest.notes || "No quest notes"}
                </pre>
              </div>
            )}
            {scope.assignmentContext.project && (
              <div>
                <strong>
                  Project · {scope.assignmentContext.project.name} · v
                  {scope.assignmentContext.project.version}
                </strong>
                <pre>
                  {scope.assignmentContext.project.description ||
                    "No project description"}
                </pre>
                {scope.assignmentContext.project.checkpoint && (
                  <p className="simulation-muted">
                    Checkpoint ·{" "}
                    {scope.assignmentContext.project.checkpoint.nextAction}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
        {scope.assignmentPrompt && (
          <div className="simulation-context-preview">
            <strong>
              Task delegation prompt · v{scope.assignmentPrompt.version}
            </strong>
            <pre>{scope.assignmentPrompt.body}</pre>
          </div>
        )}
        {scope.workflowPrompt && (
          <div className="simulation-context-preview">
            <strong>
              Workflow prompt · {scope.workflowPrompt.source} · v
              {scope.workflowPrompt.version}
            </strong>
            <pre>{scope.workflowPrompt.body}</pre>
          </div>
        )}
        {scope.crewAssets && scope.crewAssets.length > 0 && (
          <div className="simulation-context-preview">
            <strong>Crew assets</strong>
            {scope.crewAssets.map((asset) => (
              <div key={`${asset.kind}-${asset.id}-${asset.version}`}>
                <span>
                  {asset.kind} · {asset.name} · v{asset.version}
                </span>
                {asset.body && <pre>{asset.body}</pre>}
              </div>
            ))}
          </div>
        )}
        {scope.priorArtifact && (
          <details className="simulation-context-preview">
            <summary>Previous draft supplied</summary>
            <pre>{scope.priorArtifact.body}</pre>
          </details>
        )}
        {scope.items.length > 0 && !provenance?.sources.length && (
          <div className="simulation-context-preview">
            <strong>Selected library context</strong>
            {scope.items.map((item) => (
              <div key={`${item.id}-${item.version}`}>
                <Link href={`/library/${item.id}`}>
                  {item.title} Â· saved version {item.version}
                </Link>
                <pre>{item.body}</pre>
              </div>
            ))}
          </div>
        )}
      </details>
      {errorMessage}
      {revisionDialog}
      {retryOpener && assignment && (
        <AssignmentDialog
          opener={retryOpener}
          onClose={() => setRetryOpener(null)}
          initialQuestId={run.questId}
          initialAgentId={assignment.agentId}
          initialAssignment={assignment}
          commandRunId={run.id}
          commandVersion={run.version}
          commandAction="retry"
          onConflict={refreshAfterConflict}
        />
      )}
    </section>
  );
}

export type { AssignmentOptions, RunDetailPayload };
