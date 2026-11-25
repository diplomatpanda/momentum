import { createHash } from "node:crypto";
import { MOCK_HARNESS } from "../harness";
import type { GuideSource, RunCommand, RunScope, RunStatus } from "../runs";
import { WorkspaceError } from "../workspace";
import { getDb } from "./client";
import { getHarnessAvailability } from "./harnesses";
import { requireRunQueueSlot } from "./run-admission";
import { readRunOutput } from "./run-output";
import {
  readGuidePeopleContext,
  guidePeopleSelectionMatchesContext,
  type GuidePeopleContext,
  type GuidePeopleSelection,
} from "./people-agent-context";

type Tx = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;

export type GuideSourceInput = {
  kind: "project_checkpoint" | "library";
  id: string;
  version?: number;
  checksum?: string;
};

export type GuideInput = {
  requestId: string;
  question: string;
  sources: GuideSourceInput[];
  people?: GuidePeopleSelection | null;
  attemptRequestId?: string;
  preflightFingerprint?: string;
};

export type GuidePreflight = {
  fingerprint: string;
  requestId: string;
  question: string;
  destination: {
    id: "mock";
    name: string;
    available: boolean;
    reason?: string;
  };
  movement: {
    id: string;
    name: string;
    version: number;
    capabilities: string[];
  };
  sources: GuideSource[];
  peopleContext: GuidePeopleContext | null;
  peoplePermission: { enabled: boolean; reason?: string };
  unresolved: Array<GuideSourceInput | { kind: "people"; id: string }>;
  limits: { maxSources: number; maxBytes: number; estimatedBytes: number };
  scope: RunScope;
};

export type AssistantRunDetail = {
  run: {
    id: string;
    runKind: "assistant_guide";
    assistantRequestId: string;
    requestId: string;
    agentId: string;
    agentName: string;
    harnessId: string;
    harnessName: string;
    model: string | null;
    status: RunStatus;
    reviewState:
      "pending" | "accepted" | "discarded" | "changes_requested" | null;
    goal: string;
    version: number;
    error: string | null;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
  };
  request: {
    id: string;
    requestId: string;
    question: string;
    sources: GuideSource[];
    peopleContext: GuidePeopleContext | null;
    createdAt: string;
  };
  events: Awaited<ReturnType<typeof readRunOutput>>["events"];
  artifact: Awaited<ReturnType<typeof readRunOutput>>["artifact"];
  workerAvailable: boolean;
};

const MAX_SOURCES = 5;
const MAX_BYTES = 32768;
const conflict = (message: string): never => {
  throw new WorkspaceError(message, 409);
};

function sha(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

function canonicalInput(input: GuideInput) {
  const value: Record<string, unknown> = {
    question: input.question.trim(),
    sources: [...input.sources]
      .sort((a, b) => `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`))
      .map(({ kind, id }) => ({ kind, id })),
  };
  if (input.people)
    value.people = {
      personId: input.people.personId,
      interactionIds: [...input.people.interactionIds].sort(),
      followUpInteractionIds: [...input.people.followUpInteractionIds].sort(),
    };
  return JSON.stringify(value);
}

async function canonicalSources(tx: Tx, selected: GuideSourceInput[]) {
  const sources: GuideSource[] = [];
  const unresolved: GuideSourceInput[] = [];
  for (const source of selected) {
    if (source.kind === "library") {
      const [row] = await tx`SELECT id,version,title,body FROM content_items
        WHERE id=${source.id} AND owner_key='local' AND status='active' AND kind <> 'Review'`;
      if (!row) {
        unresolved.push(source);
        continue;
      }
      const body = String(row.body);
      const canonical = {
        kind: "library" as const,
        id: String(row.id),
        version: Number(row.version),
        title: String(row.title),
        body,
        checksum: sha(body),
      };
      const selectedSource = selected.find(
        (entry) => entry.kind === canonical.kind && entry.id === canonical.id,
      );
      if (
        (selectedSource?.version !== undefined &&
          selectedSource.version !== canonical.version) ||
        (selectedSource?.checksum &&
          selectedSource.checksum !== canonical.checksum)
      ) {
        unresolved.push(source);
        continue;
      }
      sources.push(canonical);
      continue;
    }
    const [row] =
      await tx`SELECT id,version,name,last_decision,next_action,checkpoint_at
      FROM projects WHERE id=${source.id} AND owner_key='local'`;
    if (
      !row ||
      row.checkpoint_at == null ||
      (!String(row.last_decision).trim() && !String(row.next_action).trim())
    ) {
      unresolved.push(source);
      continue;
    }
    const body = [
      `Decision: ${String(row.last_decision).trim() || "Not recorded."}`,
      `Next action: ${String(row.next_action).trim() || "Not recorded."}`,
    ].join("\n");
    const canonical = {
      kind: "project_checkpoint" as const,
      id: String(row.id),
      version: Number(row.version),
      title: `${String(row.name)} checkpoint`,
      body,
      checksum: sha(body),
    };
    const selectedSource = selected.find(
      (entry) => entry.kind === canonical.kind && entry.id === canonical.id,
    );
    if (
      (selectedSource?.version !== undefined &&
        selectedSource.version !== canonical.version) ||
      (selectedSource?.checksum &&
        selectedSource.checksum !== canonical.checksum)
    ) {
      unresolved.push(source);
      continue;
    }
    sources.push(canonical);
  }
  return { sources, unresolved };
}

async function preflightTx(tx: Tx, input: GuideInput): Promise<GuidePreflight> {
  const [movement] =
    await tx`SELECT id,name,version FROM agents WHERE template_id='movement' AND owner_key='local' AND enabled`;
  if (!movement) conflict("Movement is unavailable.");
  const availability = await getHarnessAvailability(tx);
  const mock = availability.harnesses.find((h) => h.id === MOCK_HARNESS.id);
  const { sources, unresolved } = await canonicalSources(tx, input.sources);
  const peopleRead = await readGuidePeopleContext(tx, input.people);
  const [peopleGrant] = peopleRead.context
    ? await tx`
        SELECT 1 FROM agent_grants
        WHERE agent_id=${movement.id} AND capability_id='read_people' AND enabled
      `
    : [null];
  const estimatedBytes =
    Buffer.byteLength(input.question) +
    sources.reduce((sum, source) => sum + Buffer.byteLength(source.body), 0) +
    (peopleRead.context
      ? Buffer.byteLength(JSON.stringify(peopleRead.context), "utf8")
      : 0);
  const scope: RunScope = {
    kind: "assistant_guide",
    goal: input.question.trim(),
    questTitle: "Movement guide",
    questNotes: null,
    items: sources
      .filter((source) => source.kind === "library")
      .map((source) => ({
        id: source.id,
        version: source.version,
        title: source.title,
        body: source.body,
      })),
    capabilityIds: [
      "read_library",
      ...(peopleRead.context ? (["read_people"] as const) : []),
      "write_draft",
    ],
    guideSources: sources,
    ...(peopleRead.context ? { peopleContext: peopleRead.context } : {}),
  };
  const fingerprint = sha(
    JSON.stringify({
      request: canonicalInput(input),
      sources: sources.map(({ kind, id, version, checksum }) => ({
        kind,
        id,
        version,
        checksum,
      })),
      ...(peopleRead.context ? { peopleContext: peopleRead.context } : {}),
      destination: "mock",
    }),
  );
  return {
    fingerprint,
    requestId: input.requestId,
    question: input.question.trim(),
    destination:
      mock?.available &&
      (!peopleRead.context || peopleGrant) &&
      estimatedBytes <= MAX_BYTES
        ? { id: "mock", name: MOCK_HARNESS.name, available: true }
        : {
            id: "mock",
            name: MOCK_HARNESS.name,
            available: false,
            reason:
              peopleRead.context && estimatedBytes > MAX_BYTES
                ? "Selected People context exceeds the 32 KiB Guide limit."
                : peopleRead.context && !peopleGrant
                  ? "Enable People access for Guide before sending."
                  : (mock?.reason ?? "The worker is unavailable."),
          },
    movement: {
      id: String(movement.id),
      name: String(movement.name),
      version: Number(movement.version),
      capabilities: [
        "read_library",
        ...(peopleRead.context ? ["read_people"] : []),
        "write_draft",
      ],
    },
    sources,
    peopleContext: peopleRead.context,
    peoplePermission: peopleRead.context
      ? {
          enabled: Boolean(peopleGrant),
          ...(!peopleGrant
            ? { reason: "Enable People access for Guide before sending." }
            : {}),
        }
      : { enabled: false },
    unresolved: [
      ...unresolved,
      ...peopleRead.unresolved.map((id) => ({
        kind: "people" as const,
        id,
      })),
    ],
    limits: { maxSources: MAX_SOURCES, maxBytes: MAX_BYTES, estimatedBytes },
    scope,
  };
}

export async function getGuidePreflight(input: GuideInput) {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", (tx) =>
    preflightTx(tx, input),
  );
}

function scopeFingerprint(preflight: GuidePreflight) {
  return preflight.fingerprint;
}

async function appendEvent(
  tx: Tx,
  runId: string,
  type: string,
  payload: Record<string, unknown>,
  requestId?: string,
) {
  const [last] =
    await tx`SELECT COALESCE(MAX(sequence),0) AS sequence FROM run_events WHERE run_id=${runId}`;
  await tx`INSERT INTO run_events(id,run_id,sequence,type,payload,request_id) VALUES(${crypto.randomUUID()},${runId},${Number(last.sequence) + 1},${type},${JSON.stringify(payload)}::text::jsonb,${requestId ?? null})`;
}

export async function submitGuide(input: GuideInput) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId},131))`;
    const [existing] =
      await tx`SELECT ar.*,r.id AS run_id,r.request_id AS run_request_id
      FROM assistant_requests ar LEFT JOIN agent_runs r ON r.assistant_request_id=ar.id AND r.owner_key=ar.owner_key
      WHERE ar.request_id=${input.requestId} AND ar.owner_key='local'
      ORDER BY r.created_at DESC NULLS LAST LIMIT 1`;
    if (existing) {
      const savedScope = existing.scope as RunScope;
      if (
        !guidePeopleSelectionMatchesContext(
          input.people,
          savedScope.peopleContext,
        )
      )
        conflict("This request ID belongs to a different People selection.");
      const savedSources = (savedScope.guideSources ?? [])
        .map(({ kind, id }) => `${kind}:${id}`)
        .sort();
      const requestedSources = input.sources
        .map(({ kind, id }) => `${kind}:${id}`)
        .sort();
      if (
        String(existing.question).trim() !== input.question.trim() ||
        JSON.stringify(savedSources) !== JSON.stringify(requestedSources)
      )
        conflict(
          "This request ID belongs to a different Movement question or scope.",
        );
      for (const selected of input.sources) {
        const saved = (savedScope.guideSources ?? []).find(
          (source) =>
            source.kind === selected.kind && source.id === selected.id,
        );
        if (
          selected.version !== undefined &&
          saved?.version !== selected.version
        )
          conflict(
            "This request ID belongs to a different Movement source version.",
          );
        if (selected.checksum && saved?.checksum !== selected.checksum)
          conflict(
            "This request ID belongs to a different Movement source checksum.",
          );
      }
      if (
        existing.run_id &&
        !input.people &&
        (!input.preflightFingerprint ||
          String(existing.fingerprint) === input.preflightFingerprint)
      )
        return {
          run: { id: String(existing.run_id) },
          request: {
            id: String(existing.id),
            requestId: String(existing.request_id),
          },
          created: false,
        };
    }
    const fresh = await preflightTx(tx, input);
    if (existing) {
      if (String(existing.fingerprint) !== scopeFingerprint(fresh))
        conflict(
          "This request ID belongs to a different Movement question or scope.",
        );
      if (existing.run_id)
        return {
          run: { id: String(existing.run_id) },
          request: {
            id: String(existing.id),
            requestId: String(existing.request_id),
          },
          created: false,
        };
    }
    if (!fresh.destination.available)
      conflict(
        fresh.destination.reason ?? "The Movement runner is unavailable.",
      );
    if (fresh.unresolved.length || fresh.limits.estimatedBytes > MAX_BYTES)
      conflict("Refresh the Movement scope before sending it.");
    if (fresh.scope.peopleContext) {
      const [grant] = await tx`
        SELECT 1 FROM agent_grants
        WHERE agent_id=${fresh.movement.id} AND capability_id='read_people' AND enabled
      `;
      if (!grant)
        conflict("Movement does not have the selected People permission.");
    }
    if (input.preflightFingerprint !== fresh.fingerprint)
      conflict("Confirm the current Movement scope before sending it.");
    await requireRunQueueSlot(tx);
    const [movement] =
      await tx`SELECT id FROM agents WHERE template_id='movement' AND owner_key='local' AND enabled`;
    const assistantId = existing?.id
      ? String(existing.id)
      : crypto.randomUUID();
    if (!existing)
      await tx`INSERT INTO assistant_requests(id,request_id,kind,question,scope,fingerprint,destination) VALUES(${assistantId},${input.requestId},'guide',${fresh.question},${JSON.stringify(fresh.scope)}::text::jsonb,${fresh.fingerprint},'mock')`;
    const runId = crypto.randomUUID();
    const runRequestId = input.attemptRequestId ?? crypto.randomUUID();
    const [attemptReplay] =
      await tx`SELECT id,assistant_request_id FROM agent_runs WHERE request_id=${runRequestId} AND owner_key='local'`;
    if (attemptReplay) {
      if (String(attemptReplay.assistant_request_id) !== assistantId)
        conflict("This attempt request ID belongs to another run.");
      return {
        run: { id: String(attemptReplay.id) },
        request: { id: assistantId, requestId: input.requestId },
        created: false,
      };
    }
    await tx`INSERT INTO agent_runs(id,assistant_request_id,agent_id,request_id,run_kind,scenario,scope,status,adapter_id,model,harness_version)
      VALUES(${runId},${assistantId},${movement.id},${runRequestId},'assistant_guide','draft',${JSON.stringify(fresh.scope)}::text::jsonb,'queued','mock',NULL,NULL)`;
    await appendEvent(
      tx,
      runId,
      "queued",
      { assistantRequestId: assistantId, destination: "mock" },
      runRequestId,
    );
    return {
      run: { id: runId, requestId: runRequestId },
      request: { id: assistantId, requestId: input.requestId },
      created: true,
    };
  });
}

function runRow(row: Row): AssistantRunDetail["run"] {
  const scope = row.scope as RunScope;
  return {
    id: String(row.id),
    runKind: "assistant_guide",
    assistantRequestId: String(row.assistant_request_id),
    requestId: String(row.request_id),
    agentId: String(row.agent_id),
    agentName: String(row.agent_name),
    harnessId: String(row.adapter_id),
    harnessName: MOCK_HARNESS.name,
    model: row.model == null ? null : String(row.model),
    status: String(row.status) as RunStatus,
    reviewState:
      row.review_state == null
        ? null
        : (String(
            row.review_state,
          ) as AssistantRunDetail["run"]["reviewState"]),
    goal: scope.goal,
    version: Number(row.version),
    error: row.error_message == null ? null : String(row.error_message),
    createdAt: date(row.created_at),
    startedAt: row.started_at == null ? null : date(row.started_at),
    finishedAt: row.finished_at == null ? null : date(row.finished_at),
  };
}

export async function getAssistantRunDetail(
  id: string,
): Promise<AssistantRunDetail | null> {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [run] =
      await tx`SELECT r.*,a.name AS agent_name,ar.request_id AS assistant_request_id_logical,ar.question,ar.scope AS request_scope,ar.created_at AS request_created_at
      FROM agent_runs r JOIN agents a ON a.id=r.agent_id
      JOIN assistant_requests ar ON ar.id=r.assistant_request_id AND ar.owner_key=r.owner_key
      WHERE r.id=${id} AND r.run_kind='assistant_guide' AND ar.kind='guide'
        AND r.owner_key='local' AND a.owner_key='local'`;
    if (!run) return null;
    const output = await readRunOutput(tx, id);
    return {
      run: runRow(run),
      request: {
        id: String(run.assistant_request_id),
        requestId: String(run.assistant_request_id_logical),
        question: String(run.question),
        sources: (run.request_scope as RunScope).guideSources ?? [],
        peopleContext: (run.request_scope as RunScope).peopleContext ?? null,
        createdAt: date(run.request_created_at),
      },
      ...output,
      workerAvailable:
        await tx`SELECT 1 FROM worker_heartbeat WHERE id=1 AND checked_at > now() - interval '12 seconds'`.then(
          (rows) => Boolean(rows[0]),
        ),
    };
  });
}

export async function commandAssistantRun(
  id: string,
  input: { action: RunCommand; requestId: string; version: number },
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId},131))`;
    const [replay] =
      await tx`SELECT run_id,payload FROM run_events WHERE request_id=${input.requestId}`;
    if (replay) {
      const payload = replay.payload as { action?: string; command?: string };
      if (
        String(replay.run_id) !== id ||
        (payload.action ?? payload.command) !== input.action
      )
        conflict("This request ID belongs to a different Movement decision.");
      return { id };
    }
    const [run] =
      await tx`SELECT * FROM agent_runs WHERE id=${id} AND run_kind='assistant_guide' AND owner_key='local' FOR UPDATE`;
    if (!run) throw new WorkspaceError("Movement run not found.", 404);
    if (Number(run.version) !== input.version)
      conflict("This Movement run changed. Reload and try again.");
    if (input.action === "cancel") {
      if (
        !["queued", "running", "awaiting_approval"].includes(String(run.status))
      )
        conflict("Only an open Movement run can be cancelled.");
      await tx`UPDATE agent_runs SET status='cancelled',finished_at=now(),updated_at=now(),version=version+1 WHERE id=${id}`;
      await appendEvent(
        tx,
        id,
        "cancelled",
        { action: input.action, assistantRequestId: run.assistant_request_id },
        input.requestId,
      );
      return { id };
    }
    if (input.action !== "accept" && input.action !== "discard")
      conflict("Movement review only supports accept, dismiss, or cancel.");
    if (run.status !== "completed" || run.review_state !== "pending")
      conflict("This Movement result is no longer awaiting review.");
    await tx`UPDATE agent_runs SET review_state=${input.action === "accept" ? "accepted" : "discarded"},updated_at=now(),version=version+1 WHERE id=${id}`;
    await appendEvent(
      tx,
      id,
      input.action === "accept" ? "accepted" : "discarded",
      { action: input.action, assistantRequestId: run.assistant_request_id },
      input.requestId,
    );
    return { id };
  });
}

export async function getAssistantRequestHistory(limit = 20) {
  const { sql } = getDb();
  const rows = await sql`SELECT ar.id,ar.request_id,ar.question,ar.created_at,
    r.id AS run_id,r.status,r.review_state,r.created_at AS run_created_at
    FROM assistant_requests ar LEFT JOIN LATERAL (
      SELECT id,status,review_state,created_at FROM agent_runs
      WHERE assistant_request_id=ar.id AND owner_key=ar.owner_key AND run_kind='assistant_guide'
      ORDER BY created_at DESC,id DESC LIMIT 1
    ) r ON TRUE
    WHERE ar.owner_key='local' AND ar.kind='guide'
    ORDER BY ar.created_at DESC,ar.id DESC LIMIT ${Math.min(Math.max(limit, 1), 50)}`;
  return rows.map((row) => ({
    id: String(row.id),
    requestId: String(row.request_id),
    question: String(row.question),
    createdAt: date(row.created_at),
    runId: row.run_id ? String(row.run_id) : null,
    status: row.status ? String(row.status) : null,
    reviewState: row.review_state ? String(row.review_state) : null,
  }));
}
