const MAX_BYTES = 65_536;
const CODEX_MODEL = "gpt-6-luna";
export const CURSOR_CLI_MODEL = "grok-4.7-medium";
const CURSOR_MODEL_LABELS = new Set([
  CURSOR_CLI_MODEL,
  "Grok 4.7 Medium",
  "Grok 4.7",
]);

function requireDraft(body) {
  if (
    typeof body !== "string" ||
    !body.trim() ||
    Buffer.byteLength(body) > MAX_BYTES
  )
    throw new Error("The runner returned an empty or oversized draft.");
  return body;
}

export function verifyCodexThread(account, threadStarted) {
  if (
    account?.account?.type !== "chatgpt" ||
    threadStarted?.model !== CODEX_MODEL ||
    threadStarted?.thread?.ephemeral !== true ||
    typeof threadStarted.thread.id !== "string" ||
    !threadStarted.thread.id
  )
    throw new Error(
      "Codex did not confirm ChatGPT sign-in and the pinned ephemeral model.",
    );
  return threadStarted.thread.id;
}

export function codexEvents(threadId, turnId) {
  let body;
  let completed = false;
  let started = false;
  return {
    accept(message) {
      const { method, params } = message;
      if (method && message.id !== undefined)
        throw new Error("Codex requested an unsupported client action.");
      if (method === "model/rerouted")
        throw new Error("Codex changed models during the turn.");
      if (!params || params.threadId !== threadId || completed) return;
      if (method === "turn/started" && params.turn?.id === turnId && !started) {
        started = true;
        return { type: "harness_started", phase: "step_started" };
      }
      if (
        params.turnId === turnId &&
        ["item/started", "item/completed"].includes(method)
      ) {
        const item = params.item;
        if (
          !["userMessage", "reasoning", "agentMessage", "plan"].includes(
            item?.type,
          )
        )
          throw new Error("Codex exposed an unsupported tool or artifact.");
        if (method === "item/completed" && item.type === "agentMessage") {
          body = requireDraft(item.text);
          return { type: "harness_step", phase: "assistant" };
        }
      }
      if (method === "turn/completed" && params.turn?.id === turnId) {
        if (!started || params.turn.status !== "completed")
          throw new Error("Codex did not complete the turn.");
        requireDraft(body);
        completed = true;
        return { type: "harness_finished", phase: "completed", finish: "stop" };
      }
    },
    result() {
      if (!completed)
        throw new Error("The Codex event stream ended before confirmation.");
      return { body };
    },
  };
}

export class CursorStreamError extends Error {
  constructor(category, message) {
    super(message);
    this.category = category;
  }
}

export function cursorEvents() {
  let sessionId;
  let result;
  return {
    accept(message) {
      if (
        ["tool_call", "approval_request", "permission_request"].includes(
          message.type,
        )
      )
        throw new CursorStreamError(
          "unsupported_tool",
          "Cursor requested an unsupported tool or permission.",
        );
      if (message.type === "system" && message.subtype === "init") {
        if (message.apiKeySource !== "login")
          throw new CursorStreamError(
            "signin",
            "Cursor did not confirm subscription sign-in.",
          );
        if (!CURSOR_MODEL_LABELS.has(message.model))
          throw new CursorStreamError(
            "model_mismatch",
            "Cursor did not confirm Grok 4.7.",
          );
        if (
          sessionId ||
          typeof message.session_id !== "string" ||
          !message.session_id
        )
          throw new CursorStreamError(
            "stream_protocol",
            "Cursor did not confirm a new session.",
          );
        sessionId = message.session_id;
        return { type: "harness_started", phase: "step_started" };
      }
      if (
        message.type === "assistant" &&
        message.session_id === sessionId &&
        sessionId &&
        !result
      )
        return { type: "harness_step", phase: "assistant" };
      if (message.type === "result") {
        if (
          result ||
          !sessionId ||
          message.session_id !== sessionId ||
          message.subtype !== "success" ||
          message.is_error !== false
        )
          throw new CursorStreamError(
            "stream_protocol",
            "Cursor did not confirm successful completion.",
          );
        result = { body: requireDraft(message.result), sessionId };
        return { type: "harness_finished", phase: "completed", finish: "stop" };
      }
    },
    result(exitCode) {
      if (exitCode !== 0 || !result)
        throw new Error("The Cursor process ended without a verified result.");
      return result;
    },
  };
}
