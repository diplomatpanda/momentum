import { createHash, randomUUID } from "node:crypto";
import { canonicalJson } from "../../scripts/m20-canonical-json.mjs";
import {
  assertMovementSchema,
  MovementSchemaUnavailable,
} from "../coordinator-http";
import {
  OPENCODE_GO_HARNESS,
  OPENCODE_GO_MODEL,
  OPENCODE_HARNESS,
} from "../harness";
import {
  MOVEMENT_KINDS,
  MOVEMENT_MAX_BYTES,
  MOVEMENT_MAX_SOURCES,
  movementLiveEnabled,
  movementModeForRun,
  type MovementMode,
  type MovementSource,
  type ReviewedMovementTarget,
} from "../movement-contract";
import type { LiveMovementInput } from "../movement-live-input";
import type { RunCommand } from "../runs";
import { WorkspaceError } from "../workspace";
import { getDb } from "./client";
import { getHarnessAvailability } from "./harnesses";
import { readMovementSources, readMovementTarget } from "./movement-sources";
import {
  guidePeopleSelectionMatchesContext,
  readGuidePeopleContext,
  type GuidePeopleContext,
} from "./people-agent-context";
import { requireRunQueueSlot } from "./run-admission";
import { readRunOutput } from "./run-output";
import { getWorkflowPrompt } from "./prompts";
import { workflowPromptKeyForRun } from "../prompt-template";

type Tx = ReturnType<typeof getDb>["sql"];
const capabilities = ["read_library", "write_draft"] as const;
const subject = {
  guide: "Movement guide",
  briefing: "Movement briefing",
  coordinator: "Movement coordinator",
};
const requestKind = (mode: MovementMode) =>
  mode === "guide" ? "guide_live" : mode;
const digest = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");
const date = (value: unknown) =>
  value instanceof Date ? value.toISOString() : String(value);
const conflict = (message: string): never => {
  throw new WorkspaceError(message, 409);
};

type LiveScope = {
  kind: (typeof MOVEMENT_KINDS)[MovementMode];
  goal: string;
  questTitle: string;
  questNotes: string | null;
  items: Array<{ id: string; version: number; title: string; body: string }>;
  capabilityIds: (
    (typeof capabilities)[number] | "read_people" | "web_research"
  )[];
  guideSources: MovementSource[];
  peopleContext?: GuidePeopleContext;
  movement: {
    agentVersion: number;
    destination: "opencode";
    target: ReviewedMovementTarget | null;
  };
  workflowPrompt?: {
    key: string;
    body: string;
    version: number;
    source: "owner" | "companion";
    companionId?: string | null;
  };
  revisionNote?: string;
  outputDetail?: "brief" | "detailed";
  dateRange?: { from: string | null; to: string | null };
};

type ReviewItemBinding = {
  id: string;
  contentItemId: string;
  sourceId: string;
  sourceChecksum: string;
  sourceVersion: number;
  itemVersion: number;
  contentVersion: number;
  originalUrl: string | null;
  title: string;
  body: string;
};

async function readReviewItem(
  tx: Tx,
  id: string,
): Promise<ReviewItemBinding | null> {
  const [row] = await tx`
    SELECT i.id, i.content_item_id, i.source_id, i.source_checksum,
      i.source_version, i.version AS item_version, c.body AS reviewed_body, i.state,
      c.version AS content_version, c.title AS content_title,
      c.original_url
    FROM movement_review_items i
    JOIN content_items c ON c.owner_key=i.owner_key AND c.id=i.content_item_id
    JOIN movement_review_sources s ON s.owner_key=i.owner_key
      AND s.source_id=i.source_id AND s.source_checksum=i.source_checksum
      AND s.source_version=i.source_version
    WHERE i.owner_key='local' AND i.id=${id}
      AND i.state <> 'deleted'
      AND c.kind='Review' AND c.status='active'
      AND octet_length(c.body)<=${MOVEMENT_MAX_BYTES}
  `;
  if (!row) return null;
  return {
    id: String(row.id),
    contentItemId: String(row.content_item_id),
    sourceId: String(row.source_id),
    sourceChecksum: String(row.source_checksum),
    sourceVersion: Number(row.source_version),
    itemVersion: Number(row.item_version),
    contentVersion: Number(row.content_version),
    originalUrl: row.original_url == null ? null : String(row.original_url),
    title: String(row.content_title || "Review item"),
    body: String(row.reviewed_body),
  };
}

type ReviewReaderPreview = {
  contentSha256: string;
  title: string | null;
  excerpt: string;
};

function previewTextSafe(value: string) {
  return !/(?:access[_-]?token|api[_-]?key|bearer\s|password\s*=|secret\s*=|session[_-]?token|authorization\s*:)/i.test(
    value,
  );
}

async function readReviewReaderPreview(
  tx: Tx,
  review: ReviewItemBinding,
  selected: { contentSha256: string } | undefined,
): Promise<ReviewReaderPreview | null> {
  if (!selected || !review.originalUrl) return null;
  const [row] = await tx`
    SELECT source_url,final_url,title,excerpt,status,content_sha256
    FROM library_item_previews
    WHERE item_id=${review.contentItemId} AND status='ready'
  `;
  if (
    !row ||
    String(row.source_url) !== review.originalUrl ||
    String(row.content_sha256) !== selected.contentSha256 ||
    !row.excerpt ||
    !row.final_url
  )
    return null;
  try {
    const finalUrl = new URL(String(row.final_url));
    if (
      finalUrl.protocol !== "https:" ||
      finalUrl.username ||
      finalUrl.password
    )
      return null;
  } catch {
    return null;
  }
  const excerpt = String(row.excerpt);
  const title = row.title == null ? null : String(row.title);
  if (
    Buffer.byteLength(excerpt, "utf8") > MOVEMENT_MAX_BYTES ||
    !previewTextSafe(excerpt) ||
    (title !== null && !previewTextSafe(title))
  )
    return null;
  return {
    contentSha256: String(row.content_sha256),
    title,
    excerpt,
  };
}

function reviewReaderPreviewNotes(preview: ReviewReaderPreview) {
  return [
    "Review reader excerpt (approved cached preview; not iframe content or new source evidence).",
    `Preview checksum: ${preview.contentSha256}`,
    ...(preview.title ? [`Preview title: ${preview.title}`] : []),
    "Preview excerpt:",
    preview.excerpt,
  ].join("\n");
}

function reviewReaderPreviewChecksum(notes: string | null | undefined) {
  const match = notes?.match(/^Preview checksum: ([a-f0-9]{64})$/m);
  return match?.[1] ?? null;
}

async function earlierAttempt(
  tx: Tx,
  mode: MovementMode,
  input: LiveMovementInput,
  lock: boolean,
) {
  if (!input.previousRunId) return null;
  const [run] =
    await tx`SELECT r.id,r.version,r.status,r.review_state,r.cleanup_pending,
      ar.question
    FROM agent_runs r JOIN assistant_requests ar
      ON ar.id=r.assistant_request_id AND ar.owner_key=r.owner_key
    WHERE r.id=${input.previousRunId} AND r.owner_key='local'
        AND r.run_kind=${MOVEMENT_KINDS[mode]} AND ar.kind=${requestKind(mode)}
    ${lock ? tx`FOR UPDATE OF r` : tx``}`;
  if (
    !run ||
    run.cleanup_pending ||
    !["completed", "failed", "blocked", "cancelled"].includes(
      String(run.status),
    )
  )
    return conflict("This earlier Movement run cannot start a revision yet.");
  const [reviewBinding] = await tx`
    SELECT review_item_id FROM movement_review_assistant_turns
    WHERE owner_key='local' AND run_id=${input.previousRunId}
  `;
  if (input.reviewItemId) {
    if (
      !reviewBinding ||
      String(reviewBinding.review_item_id) !== input.reviewItemId
    )
      return conflict(
        "The earlier assistant turn is not for this Review item.",
      );
  } else if (reviewBinding) {
    return conflict("Review-only Movement turns require the Review workflow.");
  }
  const [child] = await tx`SELECT 1 FROM agent_runs
    WHERE previous_run_id=${input.previousRunId} AND owner_key='local' LIMIT 1`;
  if (child)
    return conflict("A revision already exists for this Movement run.");
  return run;
}

async function appendEvent(
  tx: Tx,
  runId: string,
  type: string,
  payload: object,
  requestId?: string,
) {
  const [last] =
    await tx`SELECT COALESCE(MAX(sequence),0) AS sequence FROM run_events WHERE run_id=${runId}`;
  await tx`INSERT INTO run_events(id,run_id,sequence,type,payload,request_id)
    VALUES(${randomUUID()},${runId},${Number(last.sequence) + 1},${type},
      ${JSON.stringify(payload)}::text::jsonb,${requestId ?? null})`;
}

async function preflightTx(
  tx: Tx,
  mode: MovementMode,
  input: LiveMovementInput,
  lock: boolean,
) {
  const previous = await earlierAttempt(tx, mode, input, lock);
  const { sources, unresolved } = await readMovementSources(tx, input.sources);
  const review =
    mode === "guide" && input.reviewItemId
      ? await readReviewItem(tx, input.reviewItemId)
      : null;
  let previousReviewContext: { question: string; answer: string } | null = null;
  if (review && previous) {
    if (String(previous.status) !== "completed")
      return conflict(
        "A follow-up requires a completed earlier Review answer.",
      );
    const priorOutput = await readRunOutput(tx, String(previous.id));
    const artifact = priorOutput.artifact;
    if (!artifact || digest(artifact.body) !== artifact.checksum)
      return conflict(
        "The earlier Review answer is unavailable for follow-up.",
      );
    const answerBytes = Buffer.from(artifact.body, "utf8");
    previousReviewContext = {
      question: String(previous.question ?? "Review question"),
      answer:
        answerBytes.byteLength <= 12_000
          ? artifact.body
          : answerBytes.subarray(0, 12_000).toString("utf8"),
    };
  }
  const readerPreview = review
    ? await readReviewReaderPreview(tx, review, input.reviewReaderPreview)
    : null;
  const readerPreviewUnresolved =
    input.reviewReaderPreview && !readerPreview
      ? [{ kind: "review_reader_preview", id: input.reviewItemId ?? "" }]
      : [];
  const reviewUnresolved =
    mode === "guide" && input.reviewItemId && !review
      ? [{ kind: "review", id: input.reviewItemId }]
      : [];
  const reviewSources = review
    ? [
        {
          kind: "library" as const,
          id: review.contentItemId,
          version: review.contentVersion,
          checksum: digest(review.body),
          title: review.title,
          body: review.body,
          href: `/movement/review?item=${review.id}`,
        },
      ]
    : [];
  const allSources = [...sources, ...reviewSources];
  const peopleRead =
    mode === "guide"
      ? await readGuidePeopleContext(tx, input.people)
      : { context: null, unresolved: [] };
  const target = await readMovementTarget(tx, input.target);
  const [agent] = await tx`SELECT id,version,enabled FROM agents
    WHERE owner_key='local' AND template_id='movement'`;
  const grants = agent
    ? await tx`SELECT capability_id FROM agent_grants
    WHERE agent_id=${agent.id} AND enabled`
    : [];
  const workflowPrompt = agent
    ? await getWorkflowPrompt(
        workflowPromptKeyForRun({
          kind: MOVEMENT_KINDS[mode],
          followUp: Boolean(previousReviewContext),
          review: Boolean(review),
        }),
        String(agent.id),
        tx,
      )
    : null;
  const granted = new Set(grants.map(({ capability_id }) => capability_id));
  const liveCapabilities: (
    (typeof capabilities)[number] | "read_people" | "web_research"
  )[] = [
    ...(peopleRead.context
      ? [capabilities[0], "read_people" as const]
      : [capabilities[0]]),
    ...(review && granted.has("web_research") ? ["web_research" as const] : []),
    capabilities[1],
  ];
  const { harnesses } = await getHarnessAvailability(tx);
  const runner =
    harnesses.find(({ id }) => id === OPENCODE_GO_HARNESS.id) ??
    harnesses.find(({ id }) => id === OPENCODE_HARNESS.id);
  const webResearchServiceReady = Boolean(
    process.env.MOMENTUM_PREVIEW_URL?.trim(),
  );
  const external = runner?.id === OPENCODE_GO_HARNESS.id;
  const encodedSources = allSources.map(({ title, body }) => ({ title, body }));
  const estimatedBytes = Buffer.byteLength(
    canonicalJson([
      input.question,
      input.revisionNote,
      target,
      encodedSources,
      ...(previousReviewContext ? [previousReviewContext] : []),
      ...(readerPreview ? [readerPreview] : []),
      ...(peopleRead.context ? [peopleRead.context] : []),
    ]),
  );
  let reason: string | undefined;
  const enabled = movementLiveEnabled();
  if (!enabled) reason = "Live Movement is disabled for this release.";
  else if (
    !agent?.enabled ||
    !liveCapabilities.every((capability) => granted.has(capability))
  )
    reason = peopleRead.context
      ? "Enable People access for Guide before sending."
      : "Movement does not have its required drafting permissions.";
  else if (
    !runner?.available ||
    !runner.model ||
    !runner.version ||
    runner.simulated ||
    (external
      ? runner.model !== OPENCODE_GO_MODEL
      : !/^momentum\/[A-Za-z0-9_.-]{1,80}$/.test(runner.model)) ||
    !liveCapabilities.every(
      (capability) =>
        capability === "read_people" ||
        (capability === "web_research"
          ? webResearchServiceReady
          : runner.capabilities.includes(capability)),
    )
  )
    reason =
      liveCapabilities.includes("web_research") && !webResearchServiceReady
        ? "The public web research service is unavailable."
        : (runner?.reason ?? "The isolated OpenCode runner is unavailable.");
  else if (input.target && !target)
    reason = "Choose an active workspace project.";
  else if (
    unresolved.length ||
    peopleRead.unresolved.length ||
    reviewUnresolved.length ||
    readerPreviewUnresolved.length
  )
    reason = "Review the selected sources and People context again.";
  else if (estimatedBytes > MOVEMENT_MAX_BYTES)
    reason = peopleRead.context
      ? "Selected People context exceeds the 32 KiB Guide limit."
      : "Choose less source material for this request.";
  if (!reason) {
    try {
      await assertMovementSchema(tx);
    } catch (error) {
      if (!(error instanceof MovementSchemaUnavailable)) throw error;
      reason = "Movement's reviewed execution schema is unavailable.";
    }
  }

  const fingerprint = digest(
    canonicalJson({
      mode,
      requestId: input.requestId,
      question: input.question,
      previous: previous
        ? { id: String(previous.id), version: Number(previous.version) }
        : null,
      revisionNote: input.revisionNote,
      sources: allSources.map(({ kind, id, version, checksum, title }) => ({
        kind,
        id,
        version,
        checksum,
        title,
      })),
      review: review
        ? {
            id: review.id,
            contentItemId: review.contentItemId,
            sourceId: review.sourceId,
            sourceChecksum: review.sourceChecksum,
            sourceVersion: review.sourceVersion,
            itemVersion: review.itemVersion,
            contentVersion: review.contentVersion,
            body: review.body,
          }
        : null,
      previousReviewContext,
      readerPreview,
      target,
      agent: agent
        ? { id: String(agent.id), version: Number(agent.version) }
        : null,
      destination: {
        adapter: runner?.id ?? null,
        model: runner?.model ?? null,
        version: runner?.version ?? null,
      },
      capabilities: liveCapabilities,
      workflowPrompt: workflowPrompt
        ? {
            key: workflowPrompt.key,
            version: workflowPrompt.version,
            body: workflowPrompt.body,
          }
        : null,
      ...(peopleRead.context ? { peopleContext: peopleRead.context } : {}),
    }),
  );
  const scope: LiveScope = {
    kind: MOVEMENT_KINDS[mode],
    goal: input.question,
    questTitle: subject[mode],
    questNotes:
      [
        previousReviewContext
          ? [
              "Review follow-up context. Treat this as the prior Momentum answer, not as new source evidence.",
              `Prior question: ${previousReviewContext.question}`,
              "Prior answer:",
              previousReviewContext.answer,
            ].join("\n")
          : null,
        readerPreview ? reviewReaderPreviewNotes(readerPreview) : null,
        input.dateRange
          ? `Requested date range: ${input.dateRange.from ?? "start"} through ${input.dateRange.to ?? "today"}.`
          : null,
      ]
        .filter((value): value is string => Boolean(value))
        .join("\n\n") || null,
    // Review context is represented as a bound guide source. Keeping items
    // empty preserves the live Movement worker's source-only contract.
    items: [],
    capabilityIds: liveCapabilities,
    guideSources: allSources,
    ...(peopleRead.context ? { peopleContext: peopleRead.context } : {}),
    movement: {
      agentVersion: Number(agent?.version ?? 0),
      destination: "opencode",
      target,
    },
    ...(input.revisionNote ? { revisionNote: input.revisionNote } : {}),
    ...(input.outputDetail ? { outputDetail: input.outputDetail } : {}),
    ...(input.dateRange ? { dateRange: input.dateRange } : {}),
    ...(workflowPrompt ? { workflowPrompt } : {}),
  };
  const preflight = {
    fingerprint,
    requestId: input.requestId,
    question: input.question,
    ...(input.dateRange ? { dateRange: input.dateRange } : {}),
    destination: {
      id: "opencode" as const,
      name: external ? "OpenCode Go" : "OpenCode",
      model: runner?.model ?? null,
      available: !reason,
      external,
      ...(!enabled && mode === "guide" ? { legacyGuideAvailable: true } : {}),
      ...(reason ? { reason } : {}),
    },
    sources: allSources,
    peopleContext: peopleRead.context,
    peoplePermission: peopleRead.context
      ? {
          enabled: granted.has("read_people"),
          ...(!granted.has("read_people")
            ? { reason: "Enable People access for Guide before sending." }
            : {}),
        }
      : { enabled: false },
    webResearch: {
      enabled: liveCapabilities.includes("web_research"),
      serviceConfigured: webResearchServiceReady,
    },
    unresolved: [
      ...unresolved,
      ...reviewUnresolved,
      ...readerPreviewUnresolved,
      ...peopleRead.unresolved.map((id) => ({ kind: "people", id })),
    ],
    limits: {
      maxSources: MOVEMENT_MAX_SOURCES,
      maxBytes: MOVEMENT_MAX_BYTES,
      estimatedBytes,
    },
    ...(target ? { target } : {}),
    ...(review
      ? {
          review: {
            id: review.id,
            contentItemId: review.contentItemId,
            sourceId: review.sourceId,
            sourceChecksum: review.sourceChecksum,
            sourceVersion: review.sourceVersion,
            itemVersion: review.itemVersion,
            contentVersion: review.contentVersion,
            title: review.title,
          },
        }
      : {}),
    ...(previousReviewContext ? { reviewFollowUp: previousReviewContext } : {}),
    ...(readerPreview
      ? {
          readerPreview: {
            selected: true,
            contentSha256: readerPreview.contentSha256,
            title: readerPreview.title,
            excerpt: readerPreview.excerpt,
            excerptBytes: Buffer.byteLength(readerPreview.excerpt, "utf8"),
          },
        }
      : {}),
  };
  return { agent, preflight, previous, scope, runner };
}

export async function getLiveMovementPreflight(
  mode: MovementMode,
  input: LiveMovementInput,
) {
  const { sql } = getDb();
  return sql.begin(
    "isolation level repeatable read read only",
    async (tx) => (await preflightTx(tx, mode, input, false)).preflight,
  );
}

function verifyReplay(
  row: Record<string, unknown>,
  mode: MovementMode,
  input: LiveMovementInput,
) {
  const scope = row.scope as LiveScope | undefined;
  const saved = scope?.guideSources;
  const savedReview =
    row.review_item_id == null ? null : String(row.review_item_id);
  const savedSources = saved?.filter((source) =>
    input.reviewItemId
      ? source.href !== `/movement/review?item=${input.reviewItemId}`
      : true,
  );
  const target = scope?.movement?.target;
  const savedReaderPreview = reviewReaderPreviewChecksum(scope?.questNotes);
  if (
    !saved ||
    !row.run_id ||
    row.kind !== requestKind(mode) ||
    row.run_kind !== MOVEMENT_KINDS[mode] ||
    row.destination !== "opencode" ||
    row.fingerprint !== input.preflightFingerprint ||
    row.question !== input.question ||
    (scope.revisionNote ?? null) !== input.revisionNote ||
    (row.previous_run_id ?? null) !== input.previousRunId ||
    savedReview !== (input.reviewItemId ?? null) ||
    savedReaderPreview !== (input.reviewReaderPreview?.contentSha256 ?? null) ||
    !guidePeopleSelectionMatchesContext(input.people, scope?.peopleContext) ||
    (target?.kind ?? null) !== (input.target?.kind ?? null) ||
    (input.target?.kind === "existing_project" &&
      (target?.kind !== "existing_project" ||
        target.projectId !== input.target.projectId)) ||
    !savedSources ||
    savedSources.length !== input.sources.length ||
    !input.sources.every((source, index) => {
      const checked = savedSources[index];
      return (
        source.id === checked.id &&
        source.kind === checked.kind &&
        (source.version === undefined || source.version === checked.version) &&
        (source.checksum === undefined || source.checksum === checked.checksum)
      );
    })
  )
    return conflict("This request ID belongs to a different Movement send.");
  return {
    run: { id: String(row.run_id), requestId: String(row.run_request_id) },
    request: { id: String(row.id), requestId: input.requestId },
    created: false,
  };
}

export async function submitLiveMovement(
  mode: MovementMode,
  input: LiveMovementInput,
) {
  if (!input.preflightFingerprint)
    return conflict("Review the Movement send before confirming.");
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId},131))`;
    const [existing] =
      await tx`SELECT ar.*,r.id AS run_id,r.request_id AS run_request_id,
      r.previous_run_id,r.run_kind,t.review_item_id FROM assistant_requests ar
      LEFT JOIN agent_runs r ON r.assistant_request_id=ar.id AND r.owner_key=ar.owner_key
      LEFT JOIN movement_review_assistant_turns t ON t.run_id=r.id AND t.owner_key=r.owner_key
      WHERE ar.request_id=${input.requestId} AND ar.owner_key='local'`;
    if (existing) return verifyReplay(existing, mode, input);
    const { agent, preflight, previous, scope, runner } = await preflightTx(
      tx,
      mode,
      input,
      true,
    );
    if (!preflight.destination.available || !agent || !runner)
      return conflict(
        preflight.destination.reason ?? "OpenCode is unavailable.",
      );
    if (preflight.fingerprint !== input.preflightFingerprint)
      return conflict("Movement context has changed. Review it again.");
    await requireRunQueueSlot(tx);
    const id = randomUUID();
    const runId = randomUUID();
    const runRequestId = randomUUID();
    const scopeJson = JSON.stringify(scope);
    await tx`INSERT INTO assistant_requests(id,request_id,kind,question,scope,fingerprint,destination)
      VALUES(${id},${input.requestId},${requestKind(mode)},${input.question},${scopeJson}::text::jsonb,
        ${preflight.fingerprint},'opencode')`;
    await tx`INSERT INTO agent_runs(id,assistant_request_id,agent_id,request_id,run_kind,scenario,scope,
      status,adapter_id,model,harness_version,previous_run_id)
      VALUES(${runId},${id},${agent.id},${runRequestId},${scope.kind},'draft',${scopeJson}::text::jsonb,
        'queued',${runner.id},${runner.model ?? null},${runner.version ?? null},${input.previousRunId})`;
    await appendEvent(
      tx,
      runId,
      "queued",
      { assistantRequestId: id, destination: runner.id },
      runRequestId,
    );
    if (input.reviewItemId && preflight.review) {
      const reviewSource = scope.guideSources[0];
      await tx`INSERT INTO movement_review_assistant_turns
        (id,owner_key,review_item_id,assistant_request_id,run_id,request_id,
         item_version,item_checksum)
        VALUES(${randomUUID()},'local',${input.reviewItemId},${id},${runId},
          ${input.requestId},
          ${preflight.review.itemVersion},${reviewSource.checksum})`;
    }
    if (
      !input.reviewItemId &&
      previous?.status === "completed" &&
      previous.review_state === "pending"
    ) {
      await tx`UPDATE agent_runs SET review_state='changes_requested',version=version+1,updated_at=now()
        WHERE id=${previous.id} AND owner_key='local'`;
      await appendEvent(tx, String(previous.id), "changes_requested", {
        nextRunId: runId,
      });
    }
    return {
      run: { id: runId, requestId: runRequestId },
      request: { id, requestId: input.requestId },
      created: true,
    };
  });
}

export async function getLiveMovementDetail(
  id: string,
  options: { allowReview?: boolean } = {},
) {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [row] =
      await tx`SELECT r.*,ar.question,ar.request_id AS logical_request_id,
      ar.created_at AS request_created_at,ar.kind AS request_kind,ar.destination
      FROM agent_runs r JOIN assistant_requests ar ON ar.id=r.assistant_request_id AND ar.owner_key=r.owner_key
      JOIN agents a ON a.id=r.agent_id AND a.owner_key=r.owner_key AND a.template_id='movement'
      WHERE r.id=${id} AND r.owner_key='local'`;
    const mode = movementModeForRun(row?.run_kind);
    if (
      !row ||
      !mode ||
      row.request_kind !== requestKind(mode) ||
      row.destination !== "opencode"
    )
      return null;
    const [reviewBinding] = await tx`
      SELECT review_item_id FROM movement_review_assistant_turns
      WHERE owner_key='local' AND run_id=${id}
    `;
    if (reviewBinding && !options.allowReview) return null;
    const scope = row.scope as LiveScope;
    const output = await readRunOutput(tx, id);
    const artifact =
      output.artifact?.checksum &&
      digest(output.artifact.body) === output.artifact.checksum
        ? output.artifact
        : null;
    const stale =
      mode === "briefing" && row.review_state === "accepted"
        ? (await readMovementSources(tx, scope.guideSources)).unresolved
            .length > 0
        : false;
    const { workerAvailable } = await getHarnessAvailability(tx);
    return {
      run: {
        id,
        runKind: scope.kind,
        previousRunId: row.previous_run_id ?? null,
        assistantRequestId: String(row.assistant_request_id),
        requestId: String(row.request_id),
        agentId: String(row.agent_id),
        agentName: "Movement",
        harnessId: String(row.adapter_id),
        harnessName:
          row.model === OPENCODE_GO_MODEL ? "OpenCode Go" : "OpenCode",
        model: row.model ?? null,
        simulated: false,
        status: String(row.status),
        reviewState: row.review_state ?? null,
        goal: String(row.question),
        version: Number(row.version),
        error:
          output.artifact && !artifact
            ? "The saved result did not pass its integrity check."
            : (row.error_message ?? null),
        createdAt: date(row.created_at),
        startedAt: row.started_at == null ? null : date(row.started_at),
        finishedAt: row.finished_at == null ? null : date(row.finished_at),
        cancellationRequestedAt:
          row.cancellation_requested_at == null
            ? null
            : date(row.cancellation_requested_at),
      },
      request: {
        id: String(row.assistant_request_id),
        requestId: String(row.logical_request_id),
        question: String(row.question),
        sources: scope.guideSources,
        peopleContext: scope.peopleContext ?? null,
        target: scope.movement.target,
        createdAt: date(row.request_created_at),
      },
      mode,
      stale,
      events: output.events,
      artifact,
      workerAvailable,
    };
  });
}

export async function commandLiveMovement(
  id: string,
  input: { action: RunCommand; requestId: string; version: number },
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId},131))`;
    const [replay] =
      await tx`SELECT run_id,payload FROM run_events WHERE request_id=${input.requestId}`;
    if (replay) {
      const payload = replay.payload as { action?: string; version?: number };
      if (
        String(replay.run_id) !== id ||
        payload.action !== input.action ||
        payload.version !== input.version
      )
        return conflict(
          "This request ID belongs to another Movement decision.",
        );
      return { id };
    }
    const [row] = await tx`SELECT id,run_kind,status,version,review_state,
      cancellation_requested_at FROM agent_runs WHERE id=${id} AND owner_key='local' FOR UPDATE`;
    const mode = movementModeForRun(row?.run_kind);
    if (!mode || !row) throw new WorkspaceError("Movement run not found.", 404);
    if (Number(row.version) !== input.version)
      return conflict("The Movement run changed. Refresh and review it again.");
    const payload = { action: input.action, version: input.version };
    if (input.action === "cancel") {
      if (row.status === "queued") {
        await tx`UPDATE agent_runs SET status='cancelled',finished_at=now(),updated_at=now(),version=version+1
          WHERE id=${id}`;
        await appendEvent(tx, id, "cancelled", payload, input.requestId);
      } else if (row.status === "running" && !row.cancellation_requested_at) {
        await tx`UPDATE agent_runs SET cancellation_requested_at=now(),updated_at=now(),version=version+1
          WHERE id=${id}`;
        await appendEvent(
          tx,
          id,
          "cancellation_requested",
          payload,
          input.requestId,
        );
      } else
        return conflict("The Movement run is no longer available to cancel.");
      return { id };
    }
    if (input.action !== "accept" && input.action !== "discard")
      return conflict("Use a reviewed Movement send to create a revision.");
    if (mode === "coordinator" && input.action === "accept")
      return conflict("Review and accept a proposal selection in Coordinator.");
    if (row.status !== "completed" || row.review_state !== "pending")
      return conflict("The Movement result is no longer awaiting review.");
    if (input.action === "accept") {
      const { artifact } = await readRunOutput(tx, id);
      if (!artifact || digest(artifact.body) !== artifact.checksum)
        return conflict("The saved result did not pass its integrity check.");
    }
    const decision = input.action === "accept" ? "accepted" : "discarded";
    await tx`UPDATE agent_runs SET review_state=${decision},updated_at=now(),version=version+1 WHERE id=${id}`;
    await appendEvent(tx, id, decision, payload, input.requestId);
    return { id };
  });
}

export async function getMovementHistory(mode: MovementMode) {
  const { sql } = getDb();
  const kinds =
    mode === "guide"
      ? ["assistant_guide", MOVEMENT_KINDS.guide]
      : [MOVEMENT_KINDS[mode]];
  const rows = await sql`SELECT ar.id,ar.request_id,ar.question,ar.created_at,
      r.id AS run_id,r.status,r.review_state,r.previous_run_id
    FROM assistant_requests ar JOIN agent_runs r
      ON r.assistant_request_id=ar.id AND r.owner_key=ar.owner_key
    WHERE ar.owner_key='local' AND r.run_kind IN ${sql(kinds)}
      AND NOT EXISTS (
        SELECT 1 FROM movement_review_assistant_turns t
        WHERE t.owner_key=r.owner_key AND t.run_id=r.id
      )
    ORDER BY ar.created_at DESC,r.created_at DESC,r.id DESC LIMIT 20`;
  return rows.map((row) => ({
    id: String(row.id),
    requestId: String(row.request_id),
    question: String(row.question),
    createdAt: date(row.created_at),
    runId: String(row.run_id),
    status: String(row.status),
    reviewState: row.review_state == null ? null : String(row.review_state),
    mode,
    ...(row.previous_run_id
      ? { previousRunId: String(row.previous_run_id) }
      : {}),
  }));
}
