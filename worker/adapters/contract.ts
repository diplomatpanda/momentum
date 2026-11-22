import type { CapabilityId } from "../../lib/agent-policy";
import type {
  CompanionInstructions,
  HarnessConnection,
  HarnessDescriptor,
} from "../../lib/harness";
import type { RunScope } from "../types";

export type ExecutionInput = {
  runId: string;
  companion: CompanionInstructions;
  scope: RunScope;
  model?: string;
};

export type ExecutionSession = {
  nativeId: string | null;
};

export type HarnessEvent = {
  type: "harness_started" | "harness_step" | "harness_finished";
  phase: "assistant" | "step_started" | "step_finished" | "completed";
  finish?: "stop" | "length" | "unknown";
  inputTokens?: number;
  outputTokens?: number;
};

export type ExecutionControl = {
  executionKey?: string;
  signal: AbortSignal;
  authorize: () => Promise<void>;
  emit: (event: HarnessEvent) => Promise<void>;
};

export class HarnessFailure extends Error {
  constructor(
    readonly status: "blocked" | "cancelled" | "failed",
    message: string,
  ) {
    super(message);
  }
}

export interface HarnessAdapter {
  readonly descriptor: HarnessDescriptor;
  check(signal: AbortSignal): Promise<HarnessConnection>;
  start(input: ExecutionInput, signal: AbortSignal): Promise<ExecutionSession>;
  execute(
    session: ExecutionSession,
    input: ExecutionInput,
    control: ExecutionControl,
  ): Promise<{ body: string }>;
  cancel(session: ExecutionSession, signal: AbortSignal): Promise<void>;
  recoverDraft?(session: ExecutionSession): Promise<{ body: string } | null>;
  release?(session: ExecutionSession): Promise<void>;
  continueSession?(
    session: ExecutionSession,
    input: ExecutionInput,
    control: ExecutionControl,
  ): Promise<{ body: string }>;
  respondToApproval?(
    session: ExecutionSession,
    request: { id: string; capability: CapabilityId; approved: boolean },
    signal: AbortSignal,
  ): Promise<void>;
}
