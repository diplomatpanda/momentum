import assert from "node:assert/strict";
import { test } from "node:test";
import {
  codexEvents,
  cursorEvents,
  verifyCodexThread,
} from "../ops/workstation/native-events.mjs";

const codexAccount = { account: { type: "chatgpt" } };
const started = {
  model: "gpt-6-luna",
  thread: { id: "thr_fixture", ephemeral: true },
};

test("Codex binds events to the pinned ChatGPT thread and terminal draft", () => {
  const threadId = verifyCodexThread(codexAccount, started);
  const turnId = "turn_fixture";
  const read = codexEvents(threadId, turnId);
  assert.throws(() => read.result(), /before confirmation/);
  assert.equal(
    read.accept({
      method: "turn/started",
      params: { threadId, turn: { id: turnId } },
    }).type,
    "harness_started",
  );
  assert.equal(
    read.accept({
      method: "item/completed",
      params: {
        threadId,
        turnId,
        item: { type: "agentMessage", text: "Fixture draft" },
      },
    }).phase,
    "assistant",
  );
  assert.equal(
    read.accept({
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed" } },
    }).phase,
    "completed",
  );
  assert.deepEqual(read.result(), { body: "Fixture draft" });
});

test("Codex refuses model fallback, API-key auth, and tool requests", () => {
  assert.throws(
    () =>
      verifyCodexThread(codexAccount, { ...started, model: "gpt-5.6-luna" }),
    /pinned/,
  );
  assert.throws(
    () => verifyCodexThread({ account: { type: "apiKey" } }, started),
    /ChatGPT/,
  );
  const read = codexEvents("thr_fixture", "turn_fixture");
  assert.throws(
    () => read.accept({ method: "model/rerouted" }),
    /changed models/,
  );
  assert.throws(
    () =>
      read.accept({ method: "item/commandExecution/requestApproval", id: 1 }),
    /unsupported/,
  );
  assert.throws(
    () =>
      read.accept({
        method: "item/started",
        params: {
          threadId: "thr_fixture",
          turnId: "turn_fixture",
          item: { type: "mcpToolCall" },
        },
      }),
    /unsupported/,
  );
});

const cursorStart = {
  type: "system",
  subtype: "init",
  apiKeySource: "login",
  session_id: "fixture",
  model: "Grok 4.7",
};
test("Cursor requires login provenance, Grok 4.7, and a matching successful exit", () => {
  assert.throws(
    () => cursorEvents().accept({ ...cursorStart, apiKeySource: "env" }),
    /subscription/,
  );
  assert.throws(
    () => cursorEvents().accept({ ...cursorStart, model: "Grok 4.6" }),
    /Grok 4.7/,
  );
  const read = cursorEvents();
  assert.equal(read.accept(cursorStart).type, "harness_started");
  assert.throws(() => read.accept({ type: "tool_call" }), /unsupported/);
  assert.throws(
    () =>
      read.accept({
        type: "result",
        subtype: "success",
        session_id: "different",
        is_error: false,
        result: "Unexpected draft",
      }),
    /successful completion/,
  );
  read.accept({
    type: "result",
    subtype: "success",
    session_id: "fixture",
    is_error: false,
    result: "Fixture draft",
  });
  assert.throws(() => read.result(1), /without a verified result/);
  assert.deepEqual(read.result(0), {
    body: "Fixture draft",
    sessionId: "fixture",
  });
});
