import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Sql } from "postgres";
import type { HarnessDescriptor } from "../../lib/harness";
import { crewTextInstructions } from "../../lib/crew-assignment";
import {
  acknowledgeWorkstationOutcome,
  clearSettledWorkstationResults,
  enqueueWorkstationRequest,
  readAvailability,
  readProgressOutcome,
  RelayConflict,
  requestWorkstationCancellation,
} from "../../lib/workstation-store";
import {
  HarnessFailure,
  type ExecutionControl,
  type ExecutionInput,
  type ExecutionSession,
  type HarnessAdapter,
} from "./contract";
import {
  renderQuestAssignmentPromptParts,
  renderWorkflowPromptParts,
} from "../../lib/prompt-template";

export class WorkstationAdapter implements HarnessAdapter {
  constructor(
    readonly descriptor: HarnessDescriptor,
    private readonly sql: Sql,
    private readonly runnerId: string,
    private readonly model: string,
    private readonly version: string,
  ) {}

  async check(signal: AbortSignal) {
    signal.throwIfAborted();
    await clearSettledWorkstationResults(this.sql, this.runnerId);
    const connection = await readAvailability(
      this.sql,
      this.runnerId,
      this.descriptor.id,
    );
    signal.throwIfAborted();
    if (!connection.available)
      return {
        available: false,
        model: this.model,
        reason:
          connection.reasonCode === "sandbox"
            ? "Cursor unavailable — sandbox check failed."
            : "Start the verified workstation runner to use this harness.",
      };
    const adapter = connection.adapter;
    if (
      adapter.model !== this.model ||
      adapter.version !== this.version ||
      this.descriptor.capabilities.some(
        (id) => !adapter.capabilities.includes(id),
      )
    )
      return {
        available: false,
        model: this.model,
        reason: "The workstation model or runtime needs verification.",
      };
    return { available: true, model: this.model, version: this.version };
  }

  async start(_: ExecutionInput, signal: AbortSignal) {
    signal.throwIfAborted();
    // The worker saves this handle before the relay receives any dispatch.
    return { nativeId: randomUUID() };
  }

  async execute(
    session: ExecutionSession,
    input: ExecutionInput,
    control: ExecutionControl,
  ) {
    if (!session.nativeId || !control.executionKey)
      throw new Error("The workstation session or execution fence is missing.");
    const fence = {
      requestId: session.nativeId,
      runId: input.runId,
      executionKey: control.executionKey,
    };
    const { scope, companion } = input;
    if (scope.kind === "library_enrichment")
      throw new HarnessFailure(
        "blocked",
        "Library enrichment uses OpenCode Go.",
      );
    await control.authorize();
    control.signal.throwIfAborted();
    const assignmentPromptParts = scope.assignmentPrompt
      ? renderQuestAssignmentPromptParts(scope.assignmentPrompt.body, {
          quest_title: scope.questTitle,
          goal: scope.goal,
          companion_name: companion.name,
          companion_role: companion.role,
        })
      : scope.workflowPrompt?.key === "quest-assignment"
        ? renderWorkflowPromptParts(scope.workflowPrompt.body, {
            quest_title: scope.questTitle,
            goal: scope.goal,
            companion_name: companion.name,
            companion_role: companion.role,
          })
        : undefined;
    const assetInstructions = crewTextInstructions(scope.crewAssets);
    const snapshot = {
      companion: assetInstructions.length
        ? {
            ...companion,
            instructions: [companion.instructions, ...assetInstructions].join(
              "\n\n",
            ),
          }
        : companion,
      goal: scope.goal,
      title: scope.questTitle,
      notes: scope.questNotes,
      assignmentContext: scope.assignmentContext,
      sources: scope.items.map(({ title, body }) => ({ title, body })),
      revisionFeedback: scope.revisionNote,
      priorDraft: scope.priorArtifact
        ? {
            runId: scope.priorArtifact.runId,
            checksum: scope.priorArtifact.checksum,
            body: scope.priorArtifact.body,
          }
        : undefined,
      assignmentPromptParts,
    };
    if (Buffer.byteLength(JSON.stringify(snapshot)) > 48_000) {
      throw new HarnessFailure(
        "blocked",
        "The selected context exceeds the workstation runner limit. Select less context and try again.",
      );
    }
    try {
      await enqueueWorkstationRequest(this.sql, {
        ...fence,
        runnerId: this.runnerId,
        adapterId: this.descriptor.id,
        model: this.model,
        version: this.version,
        input: snapshot,
      });
    } catch (error) {
      if (error instanceof RelayConflict)
        throw new HarnessFailure("blocked", error.message);
      throw error;
    }
    let sequence = -1;
    let started = false;
    let finished = false;
    for (;;) {
      control.signal.throwIfAborted();
      const progress = await readProgressOutcome(this.sql, fence);
      if (!progress) throw new Error("The workstation dispatch is missing.");
      for (const event of progress.events) {
        if (event.sequence <= sequence) continue;
        if (event.type === "started") {
          started = true;
          await control.emit({
            type: "harness_started",
            phase: "step_started",
          });
        } else if (event.type === "step")
          await control.emit({ type: "harness_step", phase: "assistant" });
        else if (event.type === "finished") {
          finished = true;
          await control.emit({ type: "harness_finished", phase: "completed" });
        }
        sequence = event.sequence;
      }
      const { state, result } = progress.request;
      if (state === "completed") {
        await control.authorize();
        if (typeof result?.artifactBody !== "string" || !started || !finished)
          throw new Error(
            "The workstation result is missing its draft or event stream.",
          );
        return { body: result.artifactBody };
      }
      if (progress.request.lease_expired) {
        await control.authorize();
        throw new HarnessFailure(
          "blocked",
          "The workstation lease expired. The provider outcome is unknown.",
        );
      }
      if (state === "failed" || state === "blocked" || state === "cancelled")
        throw new HarnessFailure(
          state,
          "The workstation stopped without a verified draft.",
        );
      await delay(500, undefined, { signal: control.signal });
    }
  }

  async cancel(session: ExecutionSession, signal: AbortSignal) {
    if (!session.nativeId) return;
    await requestWorkstationCancellation(this.sql, session.nativeId);
    for (;;) {
      signal.throwIfAborted();
      const [dispatch] = await this
        .sql`SELECT state FROM workstation_requests WHERE request_id=${session.nativeId}`;
      if (
        !dispatch ||
        ["completed", "failed", "cancelled", "blocked"].includes(
          String(dispatch.state),
        )
      ) {
        return;
      }
      await delay(350, undefined, { signal });
    }
  }

  async recoverDraft(session: ExecutionSession) {
    if (!session.nativeId) return null;
    const [saved] = await this.sql`
      SELECT w.result->>'artifactBody' AS body FROM workstation_requests w
      WHERE w.request_id=${session.nativeId} AND w.runner_id=${this.runnerId}
        AND w.adapter_id=${this.descriptor.id} AND w.model=${this.model}
        AND w.runtime_version=${this.version} AND w.state='completed'
        AND EXISTS (SELECT 1 FROM workstation_events e WHERE e.request_id=w.id AND e.event_type='started')
        AND EXISTS (SELECT 1 FROM workstation_events e WHERE e.request_id=w.id AND e.event_type='finished')`;
    const body = saved?.body;
    return typeof body === "string" &&
      body.trim() &&
      Buffer.byteLength(body) <= 65_536
      ? { body }
      : null;
  }

  async release(session: ExecutionSession) {
    if (session.nativeId)
      await acknowledgeWorkstationOutcome(this.sql, session.nativeId);
  }
}
