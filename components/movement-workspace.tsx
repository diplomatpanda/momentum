"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createBrowserRequestId } from "../lib/browser-request-id";

export type MovementMode = "guide" | "briefing" | "coordinator";

type RequestRow = {
  id: string;
  requestId: string;
  question: string;
  createdAt: string;
  runId: string | null;
  status: string | null;
  reviewState: string | null;
  previousRunId?: string | null;
  mode?: MovementMode;
};

type Source = {
  kind: string;
  id: string;
  version: number;
  title: string;
  body: string;
  checksum: string;
  href?: string;
  updatedAt?: string | null;
};

type SourceOption = Pick<Source, "kind" | "id" | "title" | "href">;

type Preflight = {
  fingerprint: string;
  requestId: string;
  question: string;
  dateRange?: { from: string | null; to: string | null };
  destination: {
    id?: string;
    name: string;
    model?: string;
    available: boolean;
    reason?: string;
    external?: boolean;
    legacyGuideAvailable?: boolean;
  };
  sources: Source[];
  peopleContext?: {
    person: {
      id: string;
      version: number;
      checksum: string;
      displayName: string;
      organization: string | null;
    };
    interactions: {
      id: string;
      version: number;
      checksum: string;
      body: string;
    }[];
    followUps: {
      id: string;
      version: number;
      checksum: string;
      body: string;
    }[];
  } | null;
  peoplePermission?: { enabled: boolean; reason?: string };
  unresolved: { kind: string; id: string }[];
  limits: { maxSources?: number; maxBytes: number; estimatedBytes: number };
  scope?: unknown;
  target?: {
    kind: string;
    projectId?: string;
    version?: number;
    title?: string;
  };
};

type ProposalEdit = {
  itemId: string;
  targetId: string | null;
  expectedVersion: number | null;
  kind: string;
  payload: Record<string, unknown>;
};

type Proposal = {
  goal?: string;
  projectEdits?: ProposalEdit[];
  questEdits?: ProposalEdit[];
  prerequisiteEdits?: ProposalEdit[];
  recommendations?: {
    assignments?: { questId: string; agentId: string; reason?: string }[];
    equipment?: { agentId: string; capabilityId: string; reason?: string }[];
  };
};

type CoordinatorReview = {
  run: {
    id: string;
    requestId: string;
    status: string;
    reviewState: string | null;
    version: number;
  };
  request: { id: string; requestId: string; question: string; scope: unknown };
  selection: {
    proposalVersion: number;
    immutableArtifactChecksum: string;
    selectionFingerprint: string;
    sourceRefs: {
      kind: string;
      id: string;
      version: number;
      checksum: string;
    }[];
  };
  artifact: { body: string; checksum: string };
  targetLabels?: Record<string, string>;
  proposal?: {
    proposal: Proposal;
    proposalVersion: number;
    selectionFingerprint: string;
  };
  applyResult?: CoordinatorApplyResult | null;
};

type SelectionPreview = {
  runId: string;
  runVersion: number;
  proposalVersion: number;
  immutableArtifactChecksum: string;
  selectionFingerprint: string;
  selectedItemIds: string[];
  proposal?: Proposal;
};

type CoordinatorRunStatus = {
  run: {
    id: string;
    status: string;
    reviewState: string | null;
    version: number;
    error: string | null;
  };
};

type CoordinatorApplyResult = {
  items: {
    itemId?: string;
    kind: "project" | "quest" | "prerequisite";
    targetId: string;
    expectedVersion?: number | null;
    resultingVersion?: number;
  }[];
};

type WorkspaceProps = {
  initialRequests: RequestRow[];
  initialHistoryUnavailable?: boolean;
  initialMode?: MovementMode;
  previousRunId?: string;
};

type HistoryLoadState = "ready" | "loading" | "unavailable";

type MovementDraft = {
  question: string;
  sourceText: string;
  selectedKeys: string[];
  selectedPersonId: string;
  selectedInteractionIds: string[];
  selectedFollowUpIds: string[];
  targetKind: string;
  projectId: string;
  revisionNote: string;
  legacyGuide: boolean;
  briefingDetail: "brief" | "detailed";
  dateRangeFrom: string;
  dateRangeTo: string;
};

const modeCopy: Record<
  MovementMode,
  { label: string; short: string; description: string }
> = {
  guide: {
    label: "Guide",
    short: "Ask",
    description: "Ask a grounded question using only the records you select.",
  },
  briefing: {
    label: "Briefing",
    short: "Summarize",
    description:
      "Draft a source-linked briefing from a bounded workspace scope.",
  },
  coordinator: {
    label: "Coordinator",
    short: "Plan",
    description: "Turn a goal into a reviewable project and quest proposal.",
  },
};

function keyFor(source: Pick<Source, "kind" | "id">) {
  return `${source.kind}:${source.id}`;
}

function parseManualSources(value: string): { kind: string; id: string }[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((id) =>
      id.startsWith("project:")
        ? { kind: "project_checkpoint", id: id.slice("project:".length) }
        : { kind: "library", id },
    );
}

function defaultQuestion(mode: MovementMode) {
  return mode === "coordinator" ? "Plan the next step" : "";
}

function safeProposal(body: string): Proposal | null {
  try {
    const value = JSON.parse(body) as Proposal;
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function editLabel(
  edit: ProposalEdit,
  targetLabels: Record<string, string> = {},
) {
  const payload = edit.payload;
  const title = payload.title ?? payload.name ?? payload.action;
  const existing = edit.targetId ? targetLabels[edit.targetId] : undefined;
  return `${edit.kind} · ${typeof title === "string" ? title : (existing ?? edit.itemId)}`;
}

function editGroup(
  edit: ProposalEdit,
  targetLabels: Record<string, string> = {},
) {
  const payload = edit.payload;
  if (edit.kind === "project")
    return `Project · ${targetLabels[edit.targetId ?? ""] ?? edit.targetId ?? "new"}`;
  if (edit.kind === "prerequisite")
    return `Quest · ${targetLabels[String(payload.questId)] ?? String(payload.questId ?? "unresolved")}`;
  return payload.projectId
    ? `Project · ${targetLabels[String(payload.projectId)] ?? String(payload.projectId)}`
    : "Standalone quests";
}

function sourceHref(kind: string, id: string) {
  if (kind === "library") return `/library/${encodeURIComponent(id)}`;
  if (kind === "project_checkpoint")
    return `/quests/projects/${encodeURIComponent(id)}`;
  return null;
}

function sourceLabel(kind: string) {
  return kind === "project_checkpoint" ? "Project checkpoint" : kind;
}

export function MovementWorkspace({
  initialRequests,
  initialHistoryUnavailable = false,
  initialMode = "guide",
  previousRunId,
}: WorkspaceProps) {
  const router = useRouter();
  const [mode, setMode] = useState<MovementMode>(initialMode);
  const [question, setQuestion] = useState(defaultQuestion(initialMode));
  const [sourceText, setSourceText] = useState("");
  const [peopleOptions, setPeopleOptions] = useState<
    { id: string; displayName: string }[]
  >([]);
  const [peopleAccess, setPeopleAccess] = useState<{
    enabled: boolean;
    agent: { id: string; version: number };
  } | null>(null);
  const [peopleAccessBusy, setPeopleAccessBusy] = useState(false);
  const [peopleAccessError, setPeopleAccessError] = useState<string | null>(
    null,
  );
  const [selectedPersonId, setSelectedPersonId] = useState("");
  const [peopleInteractions, setPeopleInteractions] = useState<
    {
      id: string;
      occurredAt: string;
      summary: string;
      followUpOn: string | null;
    }[]
  >([]);
  const [selectedInteractionIds, setSelectedInteractionIds] = useState<
    Set<string>
  >(new Set());
  const [selectedFollowUpIds, setSelectedFollowUpIds] = useState<Set<string>>(
    new Set(),
  );
  const [sourceOptions, setSourceOptions] = useState<SourceOption[]>([]);
  const [briefingScope, setBriefingScope] = useState<{
    available: boolean;
    lastBriefingAt: string | null;
    changedSourceKeys: string[];
  } | null>(null);
  const [sinceLastBriefing, setSinceLastBriefing] = useState(false);
  const [sourceQuery, setSourceQuery] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [targetKind, setTargetKind] = useState("new_project");
  const [projectId, setProjectId] = useState("");
  const [revisionNote, setRevisionNote] = useState("");
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  const [preflightDraftFingerprint, setPreflightDraftFingerprint] = useState<
    string | null
  >(null);
  const [requests, setRequests] = useState(initialRequests);
  const historyRequest = useRef(0);
  const initialHistoryMode = useRef(initialMode);
  const currentModeRef = useRef(initialMode);
  const [historyLoadState, setHistoryLoadState] = useState<HistoryLoadState>(
    initialHistoryUnavailable ? "unavailable" : "ready",
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  const [legacyGuide, setLegacyGuide] = useState(false);
  const [briefingDetail, setBriefingDetail] = useState<"brief" | "detailed">(
    "brief",
  );
  const [dateRangeFrom, setDateRangeFrom] = useState("");
  const [dateRangeTo, setDateRangeTo] = useState("");
  const [coordinatorRunId, setCoordinatorRunId] = useState<string | null>(
    initialMode === "coordinator" ? (previousRunId ?? null) : null,
  );
  const [coordinatorRun, setCoordinatorRun] =
    useState<CoordinatorRunStatus | null>(null);
  const [activePreviousRunId, setActivePreviousRunId] = useState<
    string | undefined
  >(previousRunId);
  const [review, setReview] = useState<CoordinatorReview | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [editDrafts, setEditDrafts] = useState<Record<string, string>>({});
  const [selectionPreview, setSelectionPreview] =
    useState<SelectionPreview | null>(null);
  const [acceptRequestId, setAcceptRequestId] = useState<string | null>(null);
  const [applyRequestId, setApplyRequestId] = useState<string | null>(null);
  const [applyResult, setApplyResult] = useState<CoordinatorApplyResult | null>(
    null,
  );
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(
    new Set(),
  );
  const [applied, setApplied] = useState(false);

  // Keep the three drafting modes independent for the duration of this page
  // session. Switching modes should not erase a half-written request or its
  // bounded source selection.
  const modeDrafts = useRef<Partial<Record<MovementMode, MovementDraft>>>({});

  const [requestId, setRequestId] = useState(createBrowserRequestId);
  const selectedSources = useMemo(
    () => sourceOptions.filter((source) => selectedKeys.has(keyFor(source))),
    [selectedKeys, sourceOptions],
  );
  const visibleSourceOptions = useMemo(() => {
    const query = sourceQuery.trim().toLocaleLowerCase();
    if (!query) return sourceOptions;
    return sourceOptions.filter((source) =>
      source.title.toLocaleLowerCase().includes(query),
    );
  }, [sourceQuery, sourceOptions]);
  const draftFingerprint = useMemo(
    () =>
      JSON.stringify({
        mode,
        question,
        sourceText,
        selectedKeys: [...selectedKeys].sort(),
        selectedPersonId,
        selectedInteractionIds: [...selectedInteractionIds].sort(),
        selectedFollowUpIds: [...selectedFollowUpIds].sort(),
        targetKind,
        projectId,
        revisionNote,
        briefingDetail,
        dateRangeFrom,
        dateRangeTo,
      }),
    [
      mode,
      question,
      sourceText,
      selectedKeys,
      selectedPersonId,
      selectedInteractionIds,
      selectedFollowUpIds,
      targetKind,
      projectId,
      revisionNote,
      briefingDetail,
      dateRangeFrom,
      dateRangeTo,
    ],
  );
  const draftFingerprintRef = useRef(draftFingerprint);
  useEffect(() => {
    draftFingerprintRef.current = draftFingerprint;
  }, [draftFingerprint]);

  const refreshHistory = useCallback(async (nextMode: MovementMode) => {
    const sequence = ++historyRequest.current;
    if (currentModeRef.current === nextMode) {
      setHistoryLoadState("loading");
    }
    try {
      const response = await fetch(`/api/movement/requests?mode=${nextMode}`, {
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Movement history unavailable.");
      const body = (await response.json()) as { requests?: RequestRow[] };
      if (
        sequence === historyRequest.current &&
        currentModeRef.current === nextMode
      ) {
        setRequests(body.requests ?? []);
        setHistoryLoadState("ready");
      }
    } catch {
      if (
        sequence === historyRequest.current &&
        currentModeRef.current === nextMode
      ) {
        setHistoryLoadState("unavailable");
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    void fetch(`/api/movement/sources?mode=${mode}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Sources unavailable.");
        return (await response.json()) as {
          sources?: SourceOption[];
          projects?: { id: string; name: string }[];
          briefingScope?: {
            available: boolean;
            lastBriefingAt: string | null;
            changedSourceKeys: string[];
          };
        };
      })
      .then((body) => {
        if (!active) return;
        setSourceOptions(body.sources ?? []);
        setProjects(body.projects ?? []);
        setBriefingScope(body.briefingScope ?? null);
        setSinceLastBriefing(false);
      })
      .catch(() => {
        if (active) setSourceOptions([]);
      });
    if (initialHistoryMode.current !== mode) void refreshHistory(mode);
    initialHistoryMode.current = mode;
    if (mode === "guide") {
      void fetch("/api/movement/guide/people-access", { cache: "no-store" })
        .then(async (response) => {
          const body = (await response.json()) as {
            enabled?: boolean;
            agent?: { id: string; version: number };
            error?: string;
          };
          if (!response.ok || !body.agent)
            throw new Error(body.error ?? "Guide access is unavailable.");
          if (active)
            setPeopleAccess({
              enabled: body.enabled === true,
              agent: body.agent,
            });
        })
        .catch((error) => {
          if (active)
            setPeopleAccessError(
              error instanceof Error
                ? error.message
                : "Guide access is unavailable.",
            );
        });
      void fetch("/api/people/options", { cache: "no-store" })
        .then(async (response) =>
          response.ok
            ? ((await response.json()) as {
                people?: { id: string; displayName: string }[];
              })
            : { people: [] },
        )
        .then((body) => {
          if (active) setPeopleOptions(body.people ?? []);
        })
        .catch(() => {
          if (active) setPeopleOptions([]);
        });
    }
    return () => {
      active = false;
    };
  }, [mode, refreshHistory]);

  useEffect(() => {
    if (!previousRunId) return;
    let active = true;
    void fetch(`/api/runs/${encodeURIComponent(previousRunId)}`, {
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok)
          throw new Error("Earlier Movement draft unavailable.");
        return (await response.json()) as {
          request?: {
            question?: string;
            sources?: { kind: string; id: string }[];
          };
          run?: {
            scope?: {
              outputDetail?: "brief" | "detailed";
              dateRange?: { from: string | null; to: string | null };
            };
          };
        };
      })
      .then((body) => {
        if (!active) return;
        if (typeof body.request?.question === "string")
          setQuestion(body.request.question);
        if (body.request?.sources)
          setSelectedKeys(
            new Set(
              body.request.sources.map(
                (source) => `${source.kind}:${source.id}`,
              ),
            ),
          );
        const scope = body.run?.scope;
        if (scope?.outputDetail) setBriefingDetail(scope.outputDetail);
        if (scope?.dateRange) {
          setDateRangeFrom(scope.dateRange.from ?? "");
          setDateRangeTo(scope.dateRange.to ?? "");
        }
        setNotice(
          "Earlier question reopened as an editable draft; review its source versions before sending.",
        );
      })
      .catch(() => {
        if (active)
          setNotice(
            "Earlier Movement draft could not be reopened. Start a fresh draft.",
          );
      });
    return () => {
      active = false;
    };
  }, [previousRunId]);

  useEffect(() => {
    if (mode !== "guide" || !selectedPersonId) return;
    let active = true;
    void fetch(`/api/people/${selectedPersonId}/interactions`, {
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("People context unavailable.");
        return (await response.json()) as {
          interactions?: {
            id: string;
            occurredAt: string;
            summary: string;
            followUpOn: string | null;
          }[];
        };
      })
      .then((body) => {
        if (active) setPeopleInteractions(body.interactions ?? []);
      })
      .catch(() => {
        if (active) setPeopleInteractions([]);
      });
    return () => {
      active = false;
    };
  }, [mode, selectedPersonId]);

  useEffect(() => {
    if (mode !== "coordinator" || !coordinatorRunId) return;
    let active = true;
    let timer: number | undefined;
    let reviewLoaded = false;
    const terminal = new Set(["failed", "blocked", "cancelled"]);
    const load = async () => {
      try {
        const response = await fetch(`/api/runs/${coordinatorRunId}`, {
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Coordinator run unavailable.");
        const detail = (await response.json()) as CoordinatorRunStatus;
        if (!active) return;
        setCoordinatorRun(detail);
        if (detail.run.status === "completed" && !reviewLoaded) {
          const reviewResponse = await fetch(
            `/api/movement/coordinator/${coordinatorRunId}`,
            { cache: "no-store" },
          );
          if (!reviewResponse.ok)
            throw new Error("Coordinator review unavailable.");
          const body = (await reviewResponse.json()) as CoordinatorReview & {
            applyResult?: CoordinatorApplyResult | null;
          };
          if (!active) return;
          reviewLoaded = true;
          const parsed =
            body.proposal?.proposal ?? safeProposal(body.artifact.body);
          setReview(body);
          setProposal(parsed);
          setSelectionPreview(null);
          setAcceptRequestId(null);
          setApplyRequestId(null);
          setApplied(Boolean(body.applyResult));
          setApplyResult(body.applyResult ?? null);
          const edits = allEdits(parsed);
          setEditDrafts(
            Object.fromEntries(
              edits.map((edit) => [
                edit.itemId,
                String(edit.payload.title ?? edit.payload.name ?? ""),
              ]),
            ),
          );
          setSelectedItemIds(new Set(edits.map((edit) => edit.itemId)));
          setNotice(null);
        } else if (terminal.has(detail.run.status)) {
          setNotice(
            detail.run.error ?? `Coordinator run ${detail.run.status}.`,
          );
        } else if (!reviewLoaded) {
          timer = window.setTimeout(load, 1200);
        }
      } catch (error) {
        if (active) {
          setNotice(
            error instanceof Error
              ? error.message
              : "Coordinator run unavailable.",
          );
          timer = window.setTimeout(load, 2000);
        }
      }
    };
    void load();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [coordinatorRunId, mode]);

  function chooseMode(next: MovementMode) {
    modeDrafts.current[mode] = {
      question,
      sourceText,
      selectedKeys: [...selectedKeys],
      selectedPersonId,
      selectedInteractionIds: [...selectedInteractionIds],
      selectedFollowUpIds: [...selectedFollowUpIds],
      targetKind,
      projectId,
      revisionNote,
      legacyGuide,
      briefingDetail,
      dateRangeFrom,
      dateRangeTo,
    };
    const draft = modeDrafts.current[next] ?? {
      question: defaultQuestion(next),
      sourceText: "",
      selectedKeys: [],
      selectedPersonId: "",
      selectedInteractionIds: [],
      selectedFollowUpIds: [],
      targetKind: "new_project",
      projectId: "",
      revisionNote: "",
      legacyGuide: false,
      briefingDetail: "brief",
      dateRangeFrom: "",
      dateRangeTo: "",
    };
    currentModeRef.current = next;
    setMode(next);
    setRequests([]);
    setHistoryLoadState("loading");
    setPreflight(null);
    setNotice(null);
    setCoordinatorRunId(null);
    setCoordinatorRun(null);
    setActivePreviousRunId(undefined);
    setReview(null);
    setProposal(null);
    setSelectionPreview(null);
    setAcceptRequestId(null);
    setApplyRequestId(null);
    setApplyResult(null);
    setApplied(false);
    setQuestion(draft.question);
    setSourceText(draft.sourceText);
    setRevisionNote(draft.revisionNote);
    setSelectedKeys(new Set(draft.selectedKeys));
    setSelectedPersonId(draft.selectedPersonId);
    setSelectedInteractionIds(new Set(draft.selectedInteractionIds));
    setSelectedFollowUpIds(new Set(draft.selectedFollowUpIds));
    setTargetKind(draft.targetKind);
    setProjectId(draft.projectId);
    setPeopleInteractions([]);
    setLegacyGuide(draft.legacyGuide);
    setBriefingDetail(draft.briefingDetail);
    setDateRangeFrom(draft.dateRangeFrom);
    setDateRangeTo(draft.dateRangeTo);
    router.replace(`/movement?mode=${next}`);
  }

  function sourcePayload() {
    const selected = selectedSources.length
      ? selectedSources.map(({ kind, id }) => ({ kind, id }))
      : parseManualSources(sourceText);
    return selected;
  }

  function peoplePayload() {
    if (mode !== "guide" || !peopleAccess?.enabled || !selectedPersonId)
      return undefined;
    const payload: Record<string, unknown> = {
      personId: selectedPersonId,
      interactionIds: [...selectedInteractionIds],
      followUpInteractionIds: [...selectedFollowUpIds],
    };
    if (preflight?.peopleContext) {
      payload.personVersion = preflight.peopleContext.person.version;
      payload.personChecksum = preflight.peopleContext.person.checksum;
      payload.interactionIds = preflight.peopleContext.interactions
        .filter(({ id }) => selectedInteractionIds.has(id))
        .map(({ id, version, checksum }) => ({ id, version, checksum }));
      payload.followUpInteractionIds = preflight.peopleContext.followUps
        .filter(({ id }) => selectedFollowUpIds.has(id))
        .map(({ id, version, checksum }) => ({ id, version, checksum }));
    }
    return payload;
  }

  async function togglePeopleAccess(enabled: boolean) {
    if (!peopleAccess || peopleAccessBusy) return;
    setPeopleAccessBusy(true);
    setPeopleAccessError(null);
    try {
      const response = await fetch("/api/movement/guide/people-access", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          enabled,
          version: peopleAccess.agent.version,
        }),
      });
      const body = (await response.json()) as {
        enabled?: boolean;
        agent?: { id: string; version: number };
        error?: string;
        version?: number;
      };
      if (!response.ok || !body.agent)
        throw new Error(body.error ?? "Guide access could not be updated.");
      setPeopleAccess({
        enabled: body.enabled === true,
        agent: body.agent,
      });
      if (!enabled) {
        setSelectedPersonId("");
        setPeopleInteractions([]);
        setSelectedInteractionIds(new Set());
        setSelectedFollowUpIds(new Set());
        setPreflight(null);
      }
    } catch (error) {
      setPeopleAccessError(
        error instanceof Error
          ? error.message
          : "Guide access could not be updated.",
      );
      if ((error as Error)?.message?.includes("Refresh Guide access")) {
        void fetch("/api/movement/guide/people-access", { cache: "no-store" })
          .then((response) => response.json())
          .then((body) => {
            if (body.agent)
              setPeopleAccess({
                enabled: body.enabled === true,
                agent: body.agent,
              });
          })
          .catch(() => undefined);
      }
    } finally {
      setPeopleAccessBusy(false);
    }
  }

  async function preview() {
    if (mode !== "briefing" && !question.trim()) {
      setNotice(
        mode === "coordinator"
          ? "Describe the goal to coordinate."
          : "Provide a Movement question.",
      );
      return;
    }
    setBusy(true);
    setNotice(null);
    setOffline(false);
    // One preflight + submission (including a legacy retry) is one logical
    // request. A new preview starts a fresh request so a revision cannot be
    // mistaken for a replay of the prior send.
    const activeRequestId = createBrowserRequestId();
    const requestDraftFingerprint = draftFingerprintRef.current;
    setRequestId(activeRequestId);
    try {
      const livePayload = {
        destination: "opencode",
        requestId: activeRequestId,
        question,
        sources: sourcePayload(),
        ...(peoplePayload() ? { people: peoplePayload() } : {}),
        ...(mode === "coordinator"
          ? {
              target: {
                kind: targetKind,
                ...(projectId ? { projectId } : {}),
              },
            }
          : {}),
        ...(activePreviousRunId ? { previousRunId: activePreviousRunId } : {}),
        ...(mode === "briefing" ? { outputDetail: briefingDetail } : {}),
        ...(mode === "briefing"
          ? {
              dateRange: {
                from: dateRangeFrom || null,
                to: dateRangeTo || null,
              },
            }
          : {}),
        ...(revisionNote.trim() ? { revisionNote: revisionNote.trim() } : {}),
      };
      const post = (payload: Record<string, unknown>) =>
        fetch(`/api/movement/${mode}/preflight`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
      let response = await post(
        legacyGuide
          ? (() => {
              const fallback = { ...livePayload } as Record<string, unknown>;
              delete fallback.destination;
              return fallback;
            })()
          : livePayload,
      );
      let body = (await response.json()) as {
        preflight?: Preflight;
        error?: string;
      };
      if (
        mode === "guide" &&
        !legacyGuide &&
        !peoplePayload() &&
        body.preflight?.destination.legacyGuideAvailable === true
      ) {
        const fallback = { ...livePayload } as Record<string, unknown>;
        delete fallback.destination;
        response = await post(fallback);
        body = (await response.json()) as {
          preflight?: Preflight;
          error?: string;
        };
        if (response.ok) {
          setLegacyGuide(true);
        }
      }
      if (!response.ok)
        throw new Error(body.error ?? "Movement is unavailable.");
      if (draftFingerprintRef.current !== requestDraftFingerprint) {
        setPreflight(null);
        setPreflightDraftFingerprint(null);
        setNotice(
          "The draft changed while scope was loading. Review it again.",
        );
        return;
      }
      setPreflight(body.preflight ?? null);
      setPreflightDraftFingerprint(requestDraftFingerprint);
    } catch (error) {
      setOffline(true);
      setNotice(
        error instanceof Error ? error.message : "Movement is unavailable.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!preflight) return;
    setBusy(true);
    setNotice(null);
    try {
      const payload = {
        destination: "opencode",
        requestId,
        question,
        sources: sourcePayload(),
        preflightFingerprint: preflight.fingerprint,
        ...(mode === "guide" && peoplePayload()
          ? { people: peoplePayload() }
          : {}),
        ...(mode === "coordinator"
          ? {
              target: {
                kind: targetKind,
                ...(projectId ? { projectId } : {}),
              },
            }
          : {}),
        ...(activePreviousRunId ? { previousRunId: activePreviousRunId } : {}),
        ...(mode === "briefing" ? { outputDetail: briefingDetail } : {}),
        ...(mode === "briefing"
          ? {
              dateRange: {
                from: dateRangeFrom || null,
                to: dateRangeTo || null,
              },
            }
          : {}),
        ...(revisionNote.trim() ? { revisionNote: revisionNote.trim() } : {}),
      };
      const submitPayload = legacyGuide
        ? (() => {
            const fallback = { ...payload } as Record<string, unknown>;
            delete fallback.destination;
            return fallback;
          })()
        : payload;
      const response = await fetch(`/api/movement/${mode}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(submitPayload),
      });
      const body = (await response.json()) as {
        run?: { id: string };
        request?: { id: string };
        error?: string;
      };
      if (!response.ok || !body.run)
        throw new Error(body.error ?? "Movement could not start.");
      if (currentModeRef.current === mode) {
        setRequests((current) => [
          {
            id: body.request?.id ?? requestId,
            requestId,
            question: preflight.question || question || "Workspace briefing",
            createdAt: new Date().toISOString(),
            runId: body.run!.id,
            status: "queued",
            reviewState: mode === "coordinator" ? "pending" : null,
            previousRunId: activePreviousRunId ?? null,
            mode,
          },
          ...current,
        ]);
        void refreshHistory(mode);
      }
      if (mode === "coordinator") {
        setCoordinatorRun(null);
        setCoordinatorRunId(body.run.id);
        setPreflight(null);
      } else {
        router.push(`/runs/${body.run.id}`);
      }
    } catch (error) {
      setOffline(true);
      setNotice(
        error instanceof Error ? error.message : "Movement could not start.",
      );
    } finally {
      setBusy(false);
    }
  }

  const visibleRequests = requests.filter(
    (entry) => !entry.mode || entry.mode === mode,
  );

  return (
    <div className="movement-workspace">
      <nav className="movement-modes" aria-label="Movement modes">
        {(Object.keys(modeCopy) as MovementMode[]).map((entry) => (
          <button
            key={entry}
            type="button"
            className={
              entry === mode ? "movement-mode is-active" : "movement-mode"
            }
            aria-label={modeCopy[entry].label}
            aria-describedby={`movement-mode-detail-${entry}`}
            aria-current={entry === mode ? "page" : undefined}
            onClick={() => chooseMode(entry)}
          >
            <span>{modeCopy[entry].label}</span>
            <small id={`movement-mode-detail-${entry}`}>
              {modeCopy[entry].short}
            </small>
          </button>
        ))}
      </nav>
      <p className="movement-mode-description">{modeCopy[mode].description}</p>

      {coordinatorRunId && mode === "coordinator" ? (
        coordinatorRun?.run.status === "completed" ? (
          <CoordinatorReviewPanel
            review={review}
            proposal={proposal}
            editDrafts={editDrafts}
            setEditDrafts={setEditDrafts}
            selectedItemIds={selectedItemIds}
            applied={applied}
            applyResult={applyResult}
            busy={busy}
            notice={notice}
            onAccept={acceptCoordinator}
            onApply={applyCoordinator}
            onEdit={editCoordinator}
            selectionPreview={selectionPreview}
            onPreviewSelection={previewCoordinatorSelection}
            onSelectionChanged={selectionChanged}
            onRevise={startCoordinatorRevision}
          />
        ) : (
          <CoordinatorRunProgress
            run={coordinatorRun}
            notice={notice}
            onRevise={startCoordinatorRevision}
          />
        )
      ) : (
        <div className="movement-layout">
          <section
            className="panel movement-form"
            aria-labelledby="movement-form-title"
          >
            <h2 id="movement-form-title" className="sr-only">
              {modeCopy[mode].label} request
            </h2>
            <label htmlFor="movement-question">
              {mode === "coordinator"
                ? "Goal"
                : mode === "briefing"
                  ? "Briefing question (optional)"
                  : "Question"}
            </label>
            <textarea
              id="movement-question"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder={
                mode === "coordinator"
                  ? "Plan the next planting"
                  : "Where did the garden plan stop?"
              }
              maxLength={2000}
            />
            {mode === "briefing" && (
              <>
                <label htmlFor="movement-output-detail">
                  Briefing detail
                  <select
                    id="movement-output-detail"
                    value={briefingDetail}
                    onChange={(event) =>
                      setBriefingDetail(
                        event.target.value === "detailed"
                          ? "detailed"
                          : "brief",
                      )
                    }
                  >
                    <option value="brief">
                      Brief · key points and actions
                    </option>
                    <option value="detailed">Detailed · fuller context</option>
                  </select>
                </label>
                <fieldset className="movement-date-range">
                  <legend>Briefing date range (optional)</legend>
                  <label htmlFor="movement-date-from">From</label>
                  <input
                    id="movement-date-from"
                    type="date"
                    value={dateRangeFrom}
                    onChange={(event) => setDateRangeFrom(event.target.value)}
                  />
                  <label htmlFor="movement-date-to">To</label>
                  <input
                    id="movement-date-to"
                    type="date"
                    value={dateRangeTo}
                    onChange={(event) => setDateRangeTo(event.target.value)}
                  />
                </fieldset>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={sinceLastBriefing}
                    disabled={!briefingScope?.available || busy}
                    onChange={(event) => {
                      const enabled = event.target.checked;
                      setSinceLastBriefing(enabled);
                      if (enabled) {
                        setQuestion("What changed since my last briefing?");
                        setSelectedKeys(
                          new Set(briefingScope?.changedSourceKeys ?? []),
                        );
                        if (!briefingScope?.changedSourceKeys.length)
                          setNotice(
                            "No selected source changed since the last accepted briefing.",
                          );
                      }
                    }}
                  />
                  What changed since my last briefing?
                </label>
                <p className="form-note" role="status">
                  {briefingScope?.available
                    ? `Compared with the last accepted briefing on ${new Date(briefingScope.lastBriefingAt!).toLocaleString()}; ${briefingScope.changedSourceKeys.length} changed source${briefingScope.changedSourceKeys.length === 1 ? "" : "s"}.`
                    : "Save an accepted briefing first to establish a change checkpoint."}
                </p>
              </>
            )}
            {mode === "coordinator" && (
              <>
                <label htmlFor="movement-target">Proposal destination</label>
                <select
                  id="movement-target"
                  value={targetKind}
                  onChange={(event) => setTargetKind(event.target.value)}
                >
                  <option value="new_project">New project</option>
                  <option value="existing_project">Existing project</option>
                  <option value="standalone">Standalone quests</option>
                </select>
                {targetKind === "existing_project" && (
                  <select
                    aria-label="Existing project"
                    value={projectId}
                    onChange={(event) => setProjectId(event.target.value)}
                  >
                    <option value="">Choose a project</option>
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}
            {sourceOptions.length > 0 && (
              <fieldset className="movement-source-picker">
                <legend>
                  Available bounded context · {selectedSources.length} selected
                </legend>
                {sourceOptions.length > 6 && (
                  <input
                    aria-label="Search bounded context"
                    value={sourceQuery}
                    onChange={(event) => setSourceQuery(event.target.value)}
                    placeholder="Search selected context…"
                  />
                )}
                {visibleSourceOptions.map((source) => {
                  const key = keyFor(source);
                  return (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={selectedKeys.has(key)}
                        onChange={() =>
                          setSelectedKeys((current) => {
                            const next = new Set(current);
                            if (next.has(key)) next.delete(key);
                            else next.add(key);
                            return next;
                          })
                        }
                      />
                      <span>
                        {source.href ? (
                          <Link href={source.href}>{source.title}</Link>
                        ) : (
                          source.title
                        )}
                      </span>
                    </label>
                  );
                })}
                {visibleSourceOptions.length === 0 && (
                  <p className="empty-note">No matching context records.</p>
                )}
              </fieldset>
            )}
            <details className="movement-advanced-sources">
              <summary>Advanced source IDs</summary>
              <label htmlFor="movement-sources">
                Paste IDs when a saved record is not listed
              </label>
              <input
                id="movement-sources"
                value={sourceText}
                onChange={(event) => setSourceText(event.target.value)}
                placeholder="library ID, project:ID"
              />
            </details>
            {mode === "guide" && peopleOptions.length > 0 && (
              <fieldset className="movement-source-picker">
                <legend>People access for Guide (optional)</legend>
                <p className="form-note">
                  Off by default. Choose one person, then approve each
                  interaction or follow-up summary sent to the destination.
                  Contact channels are never included.
                </p>
                {peopleAccess ? (
                  <label>
                    <input
                      type="checkbox"
                      checked={peopleAccess.enabled}
                      disabled={peopleAccessBusy}
                      onChange={(event) =>
                        void togglePeopleAccess(event.target.checked)
                      }
                    />
                    <span>
                      {peopleAccessBusy
                        ? "Updating People access…"
                        : "Allow People access for Guide"}
                    </span>
                  </label>
                ) : (
                  <p className="form-note" role="status">
                    Loading Guide access…
                  </p>
                )}
                {peopleAccessError && (
                  <p className="empty-note" role="alert">
                    {peopleAccessError}
                  </p>
                )}
                <label htmlFor="movement-person">One person to include</label>
                <select
                  id="movement-person"
                  value={selectedPersonId}
                  disabled={!peopleAccess?.enabled || peopleAccessBusy}
                  onChange={(event) => {
                    setSelectedPersonId(event.target.value);
                    setPeopleInteractions([]);
                    setSelectedInteractionIds(new Set());
                    setSelectedFollowUpIds(new Set());
                  }}
                >
                  <option value="">No People context</option>
                  {peopleOptions.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.displayName}
                    </option>
                  ))}
                </select>
                {selectedPersonId && peopleInteractions.length > 0 && (
                  <div className="movement-people-summary-picker">
                    <span className="form-note">
                      Approve each summary sent with this Guide request.
                    </span>
                    {peopleInteractions.map((interaction) => (
                      <label key={interaction.id}>
                        <input
                          type="checkbox"
                          checked={selectedInteractionIds.has(interaction.id)}
                          onChange={() =>
                            setSelectedInteractionIds((current) => {
                              const next = new Set(current);
                              if (next.has(interaction.id))
                                next.delete(interaction.id);
                              else next.add(interaction.id);
                              return next;
                            })
                          }
                        />
                        <span>
                          Interaction {interaction.occurredAt.slice(0, 10)}:{" "}
                          {interaction.summary}
                        </span>
                      </label>
                    ))}
                    {peopleInteractions.some(
                      (interaction) => interaction.followUpOn,
                    ) && <span className="form-note">Follow-ups</span>}
                    {peopleInteractions
                      .filter((interaction) => interaction.followUpOn)
                      .map((interaction) => (
                        <label key={`follow-up:${interaction.id}`}>
                          <input
                            type="checkbox"
                            checked={selectedFollowUpIds.has(interaction.id)}
                            onChange={() =>
                              setSelectedFollowUpIds((current) => {
                                const next = new Set(current);
                                if (next.has(interaction.id))
                                  next.delete(interaction.id);
                                else next.add(interaction.id);
                                return next;
                              })
                            }
                          />
                          <span>
                            Follow-up {interaction.followUpOn}:{" "}
                            {interaction.summary}
                          </span>
                        </label>
                      ))}
                  </div>
                )}
              </fieldset>
            )}
            <p className="form-note">
              Only selected, active records are sent. Review the bounded scope
              before anything is queued.
            </p>
            {selectedSources.length > 0 && (
              <section
                className="movement-selection-summary"
                aria-label="Selected context summary"
              >
                <strong>
                  Ready to send {selectedSources.length} record
                  {selectedSources.length === 1 ? "" : "s"}
                </strong>
                <span>
                  {selectedSources
                    .slice(0, 3)
                    .map((source) => source.title)
                    .join(" · ")}
                  {selectedSources.length > 3 ? " …" : ""}
                </span>
                {mode === "guide" && (
                  <span className="form-note">
                    Starter question:{" "}
                    {selectedSources.some(
                      (source) => source.kind === "project_checkpoint",
                    )
                      ? "What changed since this checkpoint, and what is the next action?"
                      : selectedSources.some(
                            (source) => source.kind === "quest",
                          )
                        ? "What is blocking this task, and what would make it ready?"
                        : "What is the most useful next step supported by these notes?"}
                  </span>
                )}
              </section>
            )}
            {mode !== "briefing" && (
              <>
                <label htmlFor="movement-revision">
                  Revision note (optional)
                </label>
                <input
                  id="movement-revision"
                  value={revisionNote}
                  onChange={(event) => setRevisionNote(event.target.value)}
                  placeholder="What should change?"
                />
              </>
            )}
            <button
              className="primary-button"
              type="button"
              onClick={preview}
              disabled={busy || (mode !== "briefing" && !question.trim())}
            >
              {busy ? "Checking…" : "Review scope"}
            </button>
            {notice && (
              <p className="empty-note" role={offline ? "alert" : "status"}>
                {notice}
              </p>
            )}
          </section>
          <aside
            className="panel movement-history"
            aria-labelledby="movement-history-title"
          >
            <div className="section-title">
              <h2 id="movement-history-title">Request history</h2>
              <Link href="/runs">
                All runs <span aria-hidden="true">›</span>
              </Link>
            </div>
            {historyLoadState === "unavailable" && (
              <div className="empty-note" role="alert">
                <span>Request history is unavailable.</span>
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => void refreshHistory(mode)}
                >
                  Retry history
                </button>
              </div>
            )}
            {historyLoadState === "loading" ? (
              <p className="empty-note">Loading request history…</p>
            ) : visibleRequests.length ? (
              <ul>
                {visibleRequests.map((entry) => (
                  <li key={entry.runId ?? entry.requestId}>
                    <Link
                      href={
                        entry.runId
                          ? entry.mode === "coordinator" ||
                            mode === "coordinator"
                            ? `/movement?mode=coordinator&runId=${entry.runId}`
                            : `/runs/${entry.runId}`
                          : `/movement?mode=${mode}`
                      }
                    >
                      {entry.question || "Workspace briefing"}
                    </Link>
                    <span>{entry.status ?? "Saved"}</span>
                    {entry.runId && (
                      <Link
                        className="tiny-note"
                        href={`/movement?mode=${entry.mode ?? mode}&previousRunId=${entry.runId}`}
                      >
                        Reopen as editable draft
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            ) : historyLoadState === "unavailable" ? null : (
              <p>No Movement requests yet.</p>
            )}
          </aside>
        </div>
      )}

      {preflight && preflightDraftFingerprint === draftFingerprint && (
        <ScopePreview
          mode={mode}
          preflight={preflight}
          busy={busy}
          onSubmit={submit}
          onClose={() => setPreflight(null)}
        />
      )}
    </div>
  );

  async function acceptCoordinator() {
    if (!review || !proposal || !selectionPreview) return;
    setBusy(true);
    setNotice(null);
    const idempotencyKey = acceptRequestId ?? createBrowserRequestId();
    setAcceptRequestId(idempotencyKey);
    try {
      const response = await fetch(
        `/api/movement/coordinator/${review.run.id}/accept`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            requestId: idempotencyKey,
            runId: review.run.id,
            expectedVersion: selectionPreview.runVersion,
            proposalVersion: selectionPreview.proposalVersion,
            immutableArtifactChecksum:
              selectionPreview.immutableArtifactChecksum,
            selectionFingerprint: selectionPreview.selectionFingerprint,
            selectedItemIds: selectionPreview.selectedItemIds,
          }),
        },
      );
      const body = (await response.json()) as {
        error?: string;
        created?: boolean;
      };
      if (!response.ok)
        throw new Error(body.error ?? "Coordinator selection is stale.");
      setReview({
        ...review,
        run: {
          ...review.run,
          reviewState: "accepted",
          version: Number(
            (body as { proof?: { acceptedVersion?: number } }).proof
              ?.acceptedVersion ?? selectionPreview.runVersion + 1,
          ),
        },
      });
      setNotice("Selection accepted. Apply it separately when you are ready.");
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "Coordinator selection could not be accepted.",
      );
    } finally {
      setBusy(false);
    }
  }

  function startCoordinatorRevision() {
    if (!coordinatorRunId) return;
    setActivePreviousRunId(coordinatorRunId);
    setCoordinatorRunId(null);
    setCoordinatorRun(null);
    setReview(null);
    setProposal(null);
    setSelectionPreview(null);
    setAcceptRequestId(null);
    setApplyRequestId(null);
    setApplyResult(null);
    setNotice(null);
  }

  async function applyCoordinator() {
    if (!review) return;
    setBusy(true);
    setNotice(null);
    const idempotencyKey = applyRequestId ?? createBrowserRequestId();
    setApplyRequestId(idempotencyKey);
    try {
      const response = await fetch(
        `/api/movement/coordinator/${review.run.id}/apply`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            requestId: idempotencyKey,
            runId: review.run.id,
          }),
        },
      );
      const body = (await response.json()) as {
        error?: string;
        result?: CoordinatorApplyResult;
      };
      if (!response.ok)
        throw new Error(
          body.error ?? "Coordinator proposal could not be applied.",
        );
      setApplied(true);
      setApplyResult(body.result ?? null);
      setNotice("Selected coordinator changes applied once.");
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "Coordinator proposal could not be applied.",
      );
    } finally {
      setBusy(false);
    }
  }

  function selectionChanged(next: Set<string>) {
    setSelectedItemIds(next);
    setSelectionPreview(null);
    setAcceptRequestId(null);
  }

  async function previewCoordinatorSelection() {
    if (!review || selectedItemIds.size === 0) return;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/movement/coordinator/${review.run.id}/preview`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ selectedItemIds: [...selectedItemIds] }),
        },
      );
      const body = (await response.json()) as SelectionPreview & {
        error?: string;
      };
      if (!response.ok || !body.selectionFingerprint)
        throw new Error(
          body.error ?? "Coordinator selection preview is stale.",
        );
      setSelectionPreview(body);
      setNotice(
        "Selection preview is current. Accept it separately when ready.",
      );
    } catch (error) {
      setSelectionPreview(null);
      setNotice(
        error instanceof Error
          ? error.message
          : "Coordinator selection preview is stale.",
      );
    } finally {
      setBusy(false);
    }
  }

  function coordinatorReplacement() {
    if (!proposal) return null;
    return {
      projectEdits: (proposal.projectEdits ?? []).map((edit) => ({
        ...edit,
        payload: {
          ...edit.payload,
          ...(editDrafts[edit.itemId]?.trim()
            ? { name: editDrafts[edit.itemId].trim() }
            : {}),
        },
      })),
      questEdits: (proposal.questEdits ?? []).map((edit) => ({
        ...edit,
        payload: {
          ...edit.payload,
          ...(editDrafts[edit.itemId]?.trim()
            ? { title: editDrafts[edit.itemId].trim() }
            : {}),
        },
      })),
      prerequisiteEdits: proposal.prerequisiteEdits ?? [],
      recommendations: proposal.recommendations ?? {
        assignments: [],
        equipment: [],
      },
    };
  }

  async function editCoordinator() {
    if (!review || !proposal) return;
    const replacement = coordinatorReplacement();
    if (!replacement) return;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/movement/coordinator/${review.run.id}/edit`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            requestId: createBrowserRequestId(),
            runId: review.run.id,
            expectedVersion: review.run.version,
            baseArtifactChecksum: review.selection.immutableArtifactChecksum,
            baseProposalVersion: review.selection.proposalVersion,
            replace: replacement,
          }),
        },
      );
      const body = (await response.json()) as {
        error?: string;
        proposal?: Proposal;
        proposalVersion?: number;
        immutableArtifactChecksum?: string;
        selectionFingerprint?: string;
      };
      if (!response.ok || !body.proposal)
        throw new Error(body.error ?? "Coordinator edit could not be saved.");
      setProposal(body.proposal);
      setReview({
        ...review,
        run: {
          ...review.run,
          version: review.run.version + 1,
          reviewState: "pending",
        },
        selection: {
          ...review.selection,
          proposalVersion:
            body.proposalVersion ?? review.selection.proposalVersion + 1,
          immutableArtifactChecksum:
            body.immutableArtifactChecksum ??
            review.selection.immutableArtifactChecksum,
          selectionFingerprint:
            body.selectionFingerprint ?? review.selection.selectionFingerprint,
        },
      });
      setSelectedItemIds(
        new Set(allEdits(body.proposal).map((edit) => edit.itemId)),
      );
      setSelectionPreview(null);
      setAcceptRequestId(null);
      setNotice(
        "Explicit edits saved. Review the new selection before accepting it.",
      );
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "Coordinator edit could not be saved.",
      );
    } finally {
      setBusy(false);
    }
  }
}

function allEdits(proposal: Proposal | null): ProposalEdit[] {
  return [
    ...(proposal?.projectEdits ?? []),
    ...(proposal?.questEdits ?? []),
    ...(proposal?.prerequisiteEdits ?? []),
  ];
}

function ScopePreview({
  mode,
  preflight,
  busy,
  onSubmit,
  onClose,
}: {
  mode: MovementMode;
  preflight: Preflight;
  busy: boolean;
  onSubmit: () => void;
  onClose: () => void;
}) {
  return (
    <section
      className="panel movement-preflight"
      aria-labelledby="movement-scope-title"
      aria-live="polite"
    >
      <div className="section-title">
        <div>
          <h2 id="movement-scope-title">Scope preview</h2>
          <p className="tiny-note">
            Nothing is queued until you confirm this scope.
          </p>
        </div>
        <button className="link-button" type="button" onClick={onClose}>
          Edit
        </button>
      </div>
      <p>
        <strong>Destination:</strong> {preflight.destination.name}
        {preflight.destination.model
          ? ` · ${preflight.destination.model}`
          : ""}{" "}
        ·{" "}
        {preflight.destination.available
          ? "Available"
          : (preflight.destination.reason ?? "Unavailable")}
      </p>
      {preflight.destination.external && (
        <p className="form-note">
          This destination may send the displayed scope outside Momentum.
        </p>
      )}
      <p>
        <strong>Evidence:</strong> {preflight.sources.length} selected ·{" "}
        {preflight.unresolved.length} unresolved ·{" "}
        {preflight.limits.estimatedBytes}/{preflight.limits.maxBytes} bytes
      </p>
      {preflight.dateRange && (
        <p>
          <strong>Date range:</strong> {preflight.dateRange.from ?? "Any start"}{" "}
          → {preflight.dateRange.to ?? "Today"}
        </p>
      )}
      <p className="form-note">
        The cards below are the exact bounded snapshots that will be sent. Each
        version and checksum stays pinned to this request.
      </p>
      {preflight.unresolved.length > 0 && (
        <p className="empty-note" role="alert">
          Some selected records are missing or stale. Resolve them before
          sending.
        </p>
      )}
      <div className="movement-source-list">
        {preflight.sources.map((source) => (
          <article
            className="movement-source"
            key={`${source.kind}:${source.id}`}
          >
            <strong>
              {source.title} · execution snapshot v{source.version}
            </strong>
            <small>
              {source.updatedAt
                ? `Source updated ${new Date(source.updatedAt).toLocaleString()}`
                : "Source freshness unavailable"}
            </small>
            <span>{source.body}</span>
            {source.href && <Link href={source.href}>Open source</Link>}
          </article>
        ))}
        {preflight.peopleContext && (
          <div
            className="movement-source-list"
            aria-label="Selected People context"
          >
            <p
              className="form-note"
              role={preflight.peoplePermission?.enabled ? "status" : "alert"}
            >
              <strong>People access for Guide:</strong>{" "}
              {preflight.peoplePermission?.enabled
                ? "Enabled for this reviewed scope."
                : (preflight.peoplePermission?.reason ?? "Unavailable.")}
            </p>
            <article className="movement-source">
              <strong>
                Person: {preflight.peopleContext.person.displayName} · v
                {preflight.peopleContext.person.version}
              </strong>
              <span>
                {preflight.peopleContext.interactions.length} interaction
                summaries · {preflight.peopleContext.followUps.length} follow-up
                summaries
              </span>
              <span className="tiny-note">
                Person checksum: {preflight.peopleContext.person.checksum}
              </span>
            </article>
            {[
              ...preflight.peopleContext.interactions,
              ...preflight.peopleContext.followUps,
            ].map((summary) => (
              <article className="movement-source" key={`people:${summary.id}`}>
                <strong>Approved People summary · v{summary.version}</strong>
                <span>{summary.body}</span>
                <span className="tiny-note">
                  Evidence checksum: {summary.checksum}
                </span>
              </article>
            ))}
          </div>
        )}
      </div>
      {mode === "coordinator" && preflight.target && (
        <p>
          <strong>Target:</strong>{" "}
          {preflight.target.title ?? preflight.target.kind}
        </p>
      )}
      <div className="dialog-actions">
        <button
          className="primary-button"
          type="button"
          onClick={onSubmit}
          disabled={
            busy ||
            !preflight.destination.available ||
            preflight.unresolved.length > 0
          }
        >
          {busy
            ? "Sending…"
            : mode === "coordinator"
              ? "Create proposal"
              : mode === "briefing"
                ? "Draft briefing"
                : "Send to destination"}
        </button>
      </div>
    </section>
  );
}

function CoordinatorRunProgress({
  run,
  notice,
  onRevise,
}: {
  run: CoordinatorRunStatus | null;
  notice: string | null;
  onRevise: () => void;
}) {
  const terminal = Boolean(
    run && ["failed", "blocked", "cancelled"].includes(run.run.status),
  );
  return (
    <section
      className="panel movement-run-progress"
      aria-live="polite"
      aria-labelledby="coordinator-run-progress-title"
    >
      <p className="eyebrow">
        Coordinator run · {run?.run.status ?? "starting"}
      </p>
      <h2 id="coordinator-run-progress-title">
        {terminal
          ? "Coordinator run stopped"
          : "Coordinator proposal is being prepared"}
      </h2>
      <p role={terminal ? "alert" : "status"}>
        {notice ??
          (terminal
            ? (run?.run.error ?? "No proposal was produced.")
            : "Waiting for the reviewed proposal…")}
      </p>
      <div className="dialog-actions">
        <Link
          className="secondary-button"
          href={run ? `/runs/${run.run.id}` : "/runs"}
        >
          Open run details
        </Link>
        {terminal && (
          <button className="primary-button" type="button" onClick={onRevise}>
            Retry / revise
          </button>
        )}
      </div>
    </section>
  );
}

function CoordinatorReviewPanel({
  review,
  proposal,
  editDrafts,
  setEditDrafts,
  selectedItemIds,
  applied,
  applyResult,
  busy,
  notice,
  onAccept,
  onApply,
  onEdit,
  selectionPreview,
  onPreviewSelection,
  onSelectionChanged,
  onRevise,
}: {
  review: CoordinatorReview | null;
  proposal: Proposal | null;
  editDrafts: Record<string, string>;
  setEditDrafts: (next: Record<string, string>) => void;
  selectedItemIds: Set<string>;
  applied: boolean;
  applyResult: CoordinatorApplyResult | null;
  busy: boolean;
  notice: string | null;
  onAccept: () => void;
  onApply: () => void;
  onEdit: () => void;
  selectionPreview: SelectionPreview | null;
  onPreviewSelection: () => void;
  onSelectionChanged: (next: Set<string>) => void;
  onRevise: () => void;
}) {
  const edits = allEdits(proposal);
  if (!review || !proposal)
    return (
      <section className="panel" role="status">
        Loading coordinator proposal…
      </section>
    );
  const accepted = review.run.reviewState === "accepted";
  const targetLabels = review.targetLabels ?? {};
  const groupedEdits = [
    ...new Map(
      edits.map((edit) => [
        editGroup(edit, targetLabels),
        [] as ProposalEdit[],
      ]),
    ).entries(),
  ];
  for (const edit of edits) {
    const group = groupedEdits.find(
      ([label]) => label === editGroup(edit, targetLabels),
    );
    group?.[1].push(edit);
  }
  const scope = review.request.scope as Record<string, unknown>;
  const movementTarget =
    scope.movement && typeof scope.movement === "object"
      ? (scope.movement as Record<string, unknown>).target
      : null;
  const destinationLabel =
    movementTarget && typeof movementTarget === "object"
      ? String(
          (movementTarget as Record<string, unknown>).title ??
            (movementTarget as Record<string, unknown>).kind ??
            "workspace",
        )
      : "workspace";
  return (
    <section
      className="movement-coordinator-review"
      aria-labelledby="coordinator-review-title"
    >
      <div className="panel">
        <p className="eyebrow">Coordinator proposal · {review.run.status}</p>
        <h2 id="coordinator-review-title">
          {proposal.goal ?? review.request.question}
        </h2>
        <p className="form-note">
          Choose the exact edits to include. Accepting the selection is separate
          from applying workspace changes.
        </p>
        <div className="coordinator-review-summary" role="status">
          <strong>
            {edits.length} proposed change{edits.length === 1 ? "" : "s"}
          </strong>
          <span>
            {new Set(edits.map((edit) => edit.targetId ?? "new")).size}{" "}
            destination record
            {new Set(edits.map((edit) => edit.targetId ?? "new")).size === 1
              ? ""
              : "s"}
          </span>
          <span>Destination: {destinationLabel}</span>
        </div>
        {edits.some((edit) => edit.targetId) && (
          <p className="form-note">
            Existing destinations are marked as possible duplicates; open the
            linked record before including a change.
          </p>
        )}
        <div className="coordinator-edit-list" aria-label="Proposed edits">
          {edits.length ? (
            groupedEdits.map(([groupLabel, groupEdits]) => (
              <section key={groupLabel} aria-label={groupLabel}>
                <h3>{groupLabel}</h3>
                {groupEdits.map((edit) => (
                  <label className="coordinator-edit" key={edit.itemId}>
                    <input
                      type="checkbox"
                      checked={selectedItemIds.has(edit.itemId)}
                      disabled={accepted || applied}
                      onChange={() => {
                        const next = new Set(selectedItemIds);
                        if (next.has(edit.itemId)) next.delete(edit.itemId);
                        else next.add(edit.itemId);
                        onSelectionChanged(next);
                      }}
                    />
                    <span>
                      <strong>{editLabel(edit, targetLabels)}</strong>
                      {edit.targetId &&
                        (edit.kind === "project" || edit.kind === "quest") && (
                          <Link
                            href={
                              edit.kind === "project"
                                ? `/quests/projects/${encodeURIComponent(edit.targetId)}`
                                : `/tasks/${encodeURIComponent(edit.targetId)}`
                            }
                          >
                            Compare existing {edit.kind}
                          </Link>
                        )}
                      {edit.targetId &&
                        (edit.kind === "project" || edit.kind === "quest") && (
                          <small>
                            Before → after · Proposed{" "}
                            {String(
                              edit.payload.name ??
                                edit.payload.title ??
                                "update",
                            )}{" "}
                            · existing{" "}
                            {targetLabels[edit.targetId] ?? edit.targetId}
                          </small>
                        )}
                      <small>
                        {edit.targetId ? "Linked record" : "New record"}
                      </small>
                      {edit.kind === "prerequisite" && (
                        <span className="coordinator-prerequisite-pair">
                          <small>
                            {String(edit.payload.action ?? "change")}{" "}
                            prerequisite:{" "}
                            {targetLabels[
                              String(edit.payload.prerequisiteQuestId)
                            ] ??
                              String(
                                edit.payload.prerequisiteQuestId ??
                                  "unresolved",
                              )}{" "}
                            →{" "}
                            {targetLabels[String(edit.payload.questId)] ??
                              String(edit.payload.questId ?? "unresolved")}
                          </small>
                          {typeof edit.payload.prerequisiteQuestId ===
                            "string" && (
                            <Link
                              href={
                                "/tasks/" +
                                encodeURIComponent(
                                  edit.payload.prerequisiteQuestId,
                                )
                              }
                            >
                              Open prerequisite task
                            </Link>
                          )}
                          {typeof edit.payload.questId === "string" && (
                            <Link
                              href={
                                "/tasks/" +
                                encodeURIComponent(edit.payload.questId)
                              }
                            >
                              Open dependent task
                            </Link>
                          )}
                        </span>
                      )}
                      {edit.targetId && (
                        <details>
                          <summary>Evidence details</summary>
                          <small>Target ID · {edit.targetId}</small>
                        </details>
                      )}
                      {!accepted &&
                        !applied &&
                        (edit.kind === "project" || edit.kind === "quest") && (
                          <input
                            aria-label={`Edit ${edit.kind} title`}
                            value={editDrafts[edit.itemId] ?? ""}
                            onChange={(event) =>
                              setEditDrafts({
                                ...editDrafts,
                                [edit.itemId]: event.target.value,
                              })
                            }
                          />
                        )}
                    </span>
                  </label>
                ))}
              </section>
            ))
          ) : (
            <p className="empty-note">No editable changes were proposed.</p>
          )}
        </div>
        {proposal.recommendations?.assignments?.length ? (
          <p className="form-note">
            Assignments are recommendations only and require their own review
            before any run starts.
          </p>
        ) : null}
        {notice && (
          <p className="empty-note" role="status">
            {notice}
          </p>
        )}
        {selectionPreview && !accepted && !applied && (
          <p className="form-note" role="status">
            Selection preview current for{" "}
            {selectionPreview.selectedItemIds.length} edit(s). Review it before
            accepting.
          </p>
        )}
        <div className="dialog-actions">
          {!accepted && !applied && (
            <button
              className="secondary-button"
              type="button"
              onClick={onEdit}
              disabled={busy}
            >
              Save explicit edits
            </button>
          )}
          {!accepted && !applied && (
            <button
              className="secondary-button"
              type="button"
              onClick={onPreviewSelection}
              disabled={busy || selectedItemIds.size === 0}
            >
              {selectionPreview
                ? "Refresh selection preview"
                : "Preview selected changes"}
            </button>
          )}
          {!accepted && !applied && (
            <button
              className="primary-button"
              type="button"
              onClick={onAccept}
              disabled={busy || !selectionPreview}
            >
              Accept selected edits
            </button>
          )}
          {accepted && !applied && (
            <button
              className="primary-button"
              type="button"
              onClick={onApply}
              disabled={busy}
            >
              Apply once
            </button>
          )}
          {applied && (
            <>
              <span className="status-pill status-green">Applied once</span>
              <Link className="secondary-button" href="/tasks?focus=new">
                Open Tasks filtered to new work
              </Link>
            </>
          )}
          {!applied && (
            <button
              className="secondary-button"
              type="button"
              onClick={onRevise}
            >
              Revise proposal
            </button>
          )}
        </div>
        {applyResult?.items.length ? (
          <section
            className="movement-applied-items"
            aria-labelledby="movement-applied-items-title"
          >
            <h3 id="movement-applied-items-title">Applied workspace items</h3>
            <ul>
              {applyResult.items.map((item, index) => (
                <li key={`${item.kind}:${item.targetId}:${index}`}>
                  {item.kind === "project" ? (
                    <Link href={`/quests/projects/${item.targetId}`}>
                      Open project
                    </Link>
                  ) : item.kind === "quest" ? (
                    <Link href={`/tasks/${item.targetId}`}>Open task</Link>
                  ) : (
                    <span>Prerequisite updated</span>
                  )}
                  <details>
                    <summary>Evidence details</summary>
                    <small>Target ID · {item.targetId}</small>
                  </details>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
      <section
        className="panel movement-sources"
        aria-labelledby="coordinator-evidence-title"
      >
        <h3 id="coordinator-evidence-title">Source-linked context</h3>
        {review.selection.sourceRefs.length ? (
          review.selection.sourceRefs.map((source) => (
            <div key={`${source.kind}:${source.id}`}>
              <strong>
                {sourceHref(source.kind, source.id) ? (
                  <Link href={sourceHref(source.kind, source.id)!}>
                    {sourceLabel(source.kind)}
                  </Link>
                ) : (
                  sourceLabel(source.kind)
                )}
              </strong>{" "}
              · v{source.version}{" "}
              <details>
                <summary>Evidence details</summary>
                <small>
                  Source ID · {source.id} · Checksum · {source.checksum}
                </small>
              </details>
            </div>
          ))
        ) : (
          <p className="empty-note">No source references were stored.</p>
        )}
      </section>
    </section>
  );
}
