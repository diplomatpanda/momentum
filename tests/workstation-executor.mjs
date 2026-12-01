import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import {
  buildDraftPrompt,
  createExecutor,
} from "../scripts/workstation-executor.mjs";
import {
  executorStatus,
  openExecutor,
  readMessages,
  workstationProtocolVersion,
  writeMessage,
} from "../scripts/workstation-local.mjs";

const execute = promisify(execFile);

test("the native prompt numbers only supplied source snapshots", () => {
  const prompt = buildDraftPrompt({
    companion: {
      name: "Scout",
      role: "Research",
      instructions: "Summarize evidence",
      specialties: [],
    },
    title: "Fixture quest",
    goal: "Draft a summary",
    sources: [{ title: "Fixture source", body: "A supplied value." }],
    revisionFeedback: "Be concise.",
    assignmentContext: {
      version: 1,
      selection: { quest: true, project: false },
      quest: {
        id: "quest",
        version: 1,
        title: "Parent quest",
        notes: "Context",
      },
    },
  });
  const [instruction, payload] = prompt.split("\n\n", 2);
  assert.match(instruction, /\[source N\]/);
  assert.deepEqual(JSON.parse(payload).sources, [
    { reference: 1, title: "Fixture source", body: "A supplied value." },
  ]);
  assert.equal(JSON.parse(payload).revisionFeedback, "Be concise.");
  assert.equal(
    JSON.parse(payload).assignmentContext.quest.title,
    "Parent quest",
  );
});

test("the native prompt renders the saved assignment template", () => {
  const prompt = buildDraftPrompt({
    companion: {
      name: "Scout",
      role: "Research",
      instructions: "Summarize evidence",
      specialties: [],
    },
    title: "Fixture quest",
    goal: "Draft a summary",
    assignmentPromptParts: {
      beforeContext: "Scout · Fixture quest · Draft a summary\n\n",
      afterContext: "\n\nKeep it brief.",
    },
    sources: [{ title: "Fixture source", body: "A supplied value." }],
  });
  const [instruction, template, context, after] = prompt.split("\n\n");
  assert.match(instruction, /\[source N\]/);
  assert.equal(template, "Scout · Fixture quest · Draft a summary");
  assert.deepEqual(JSON.parse(context).sources, [
    { reference: 1, title: "Fixture source", body: "A supplied value." },
  ]);
  assert.equal(after, "Keep it brief.");
});

test("a slow provider probe stays unavailable and shares its eventual result", async () => {
  const directory = await mkdtemp(join(tmpdir(), "momentum-probe-"));
  const socketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\momentum-${randomUUID()}`
      : join(directory, "executor.sock");
  const readiness = Promise.withResolvers();
  let probes = 0;
  const executor = createExecutor({
    providerId: "cursor",
    version: "fixture",
    probe: () => {
      probes++;
      return readiness.promise;
    },
  });
  const probe = () =>
    executorStatus(socketPath, "probe", AbortSignal.timeout(3000));
  try {
    executor.listen(socketPath);
    await once(executor, "listening");
    const answers = await Promise.all([probe(), probe()]);
    assert.ok(answers.every(({ available }) => available === false));
    assert.ok(
      answers.every(
        ({ protocolVersion }) => protocolVersion === workstationProtocolVersion,
      ),
    );
    assert.equal(probes, 1);
    readiness.resolve(true);
    assert.equal((await probe()).available, true);
    assert.equal(probes, 1);
  } finally {
    readiness.resolve(false);
    await new Promise((resolve) => executor.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

async function runSocket(socketPath, assignment) {
  const socket = openExecutor(socketPath, AbortSignal.timeout(3000));
  const messages = [];
  try {
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    await writeMessage(socket, { action: "run", ...assignment });
    for await (const message of readMessages(socket)) messages.push(message);
    return messages;
  } finally {
    socket.destroy();
  }
}

function sandboxAssignment() {
  return {
    requestId: randomUUID(),
    model: "grok-4.7",
    version: "fixture",
    input: { goal: "Prepare a sample draft." },
  };
}

test("a stale Cursor sandbox failure withdraws cached readiness immediately", async () => {
  const directory = await mkdtemp(join(tmpdir(), "momentum-stale-sandbox-"));
  const socketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\momentum-${randomUUID()}`
      : join(directory, "executor.sock");
  let probes = 0;
  const executor = createExecutor({
    providerId: "cursor",
    version: "fixture",
    probe: async () => {
      probes++;
      return true;
    },
    run: async () => {
      throw Object.assign(new Error("sandbox unavailable"), {
        code: "cursor_sandbox_unavailable",
        status: "blocked",
      });
    },
  });
  try {
    executor.listen(socketPath);
    await once(executor, "listening");
    assert.equal(
      (await executorStatus(socketPath, "probe", AbortSignal.timeout(3000)))
        .available,
      true,
    );
    const failure = await runSocket(socketPath, sandboxAssignment());
    assert.deepEqual(failure, [{ action: "failure", status: "blocked" }]);
    const status = await executorStatus(
      socketPath,
      "probe",
      AbortSignal.timeout(3000),
    );
    assert.equal(status.available, false);
    assert.equal(status.reasonCode, "sandbox");
    assert.equal(probes, 1);
  } finally {
    await new Promise((resolve) => executor.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test("an in-flight probe cannot restore readiness after a stale sandbox failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "momentum-inflight-sandbox-"));
  const socketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\momentum-${randomUUID()}`
      : join(directory, "executor.sock");
  const readiness = Promise.withResolvers();
  const executor = createExecutor({
    providerId: "cursor",
    version: "fixture",
    probe: () => readiness.promise,
    run: async () => {
      throw Object.assign(new Error("sandbox unavailable"), {
        code: "cursor_sandbox_unavailable",
        status: "blocked",
      });
    },
  });
  try {
    executor.listen(socketPath);
    await once(executor, "listening");
    const probe = executorStatus(
      socketPath,
      "probe",
      AbortSignal.timeout(3000),
    );
    await delay(30);
    const failure = await runSocket(socketPath, sandboxAssignment());
    assert.deepEqual(failure, [{ action: "failure", status: "blocked" }]);
    readiness.resolve(true);
    assert.equal((await probe).available, false);
    const status = await executorStatus(
      socketPath,
      "probe",
      AbortSignal.timeout(3000),
    );
    assert.equal(status.available, false);
    assert.equal(status.reasonCode, "sandbox");
  } finally {
    readiness.resolve(false);
    await new Promise((resolve) => executor.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

async function exerciseExecutor(rejectRenewal, providerId = "codex") {
  const directory = await mkdtemp(join(tmpdir(), "momentum-relay-"));
  const socketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\momentum-${randomUUID()}`
      : join(directory, "relay.sock");
  const version = "test-version";
  const assignment = {
    requestId: randomUUID(),
    runId: randomUUID(),
    executionKey: randomUUID(),
    leaseToken: randomUUID(),
    adapterId: providerId,
    model: providerId === "cursor" ? "grok-4.7" : "gpt-6-luna",
    runtimeVersion: version,
    input: { goal: "Prepare a sample draft." },
  };
  const trace = [];
  const executor = createExecutor({
    providerId,
    version,
    probe: async () => true,
    async run(input, { signal, onEvent }) {
      assert.deepEqual(input, assignment.input);
      trace.push("local-start");
      try {
        await onEvent({ type: "harness_started" });
        await delay(rejectRenewal ? 5000 : 2180, undefined, { signal });
        await onEvent({ type: "harness_finished" });
        return { body: "Synthetic draft", nativeSessionId: "session-fixture" };
      } finally {
        // Keep the executor occupied long enough to check the relay waits for closure.
        await delay(70);
        trace.push("local-exit");
      }
    },
  });
  const received = [];
  const remote = createServer(async (request, response) => {
    const fragments = [];
    for await (const chunk of request) fragments.push(chunk);
    const message = JSON.parse(Buffer.concat(fragments));
    trace.push(message.action);
    received.push(message);
    response.setHeader("content-type", "application/json");
    if (message.action === "poll")
      return response.end(JSON.stringify({ assignment }));
    if (rejectRenewal && message.action === "renew") response.statusCode = 409;
    response.end(JSON.stringify({ ok: response.statusCode === 200 }));
  });
  try {
    executor.listen(socketPath);
    remote.listen(0, "127.0.0.1");
    await Promise.all([once(executor, "listening"), once(remote, "listening")]);
    const job = execute(
      process.execPath,
      ["scripts/workstation-relay.mjs", "--once"],
      {
        env: {
          ...process.env,
          MOMENTUM_ALLOW_RELAY_FIXTURES: "1",
          MOMENTUM_ENABLE_WORKSTATION_NATIVE: "1",
          MOMENTUM_NATIVE_EXECUTION: "enabled",
          MOMENTUM_RELAY_EXECUTION_MODE: "native",
          MOMENTUM_RELAY_STATE_DIR: directory,
          [`MOMENTUM_${providerId.toUpperCase()}_SOCKET`]: socketPath,
          [`MOMENTUM_${providerId.toUpperCase()}_CLI_VERSION`]: version,
          MOMENTUM_RUNNER_URL: `http://127.0.0.1:${remote.address().port}/api/runner/v1`,
          MOMENTUM_RUNNER_TOKEN_FILE: "",
          MOMENTUM_WORKSTATION_RUNNER_TOKEN:
            "fixture-token-for-local-tests-only",
          MOMENTUM_WORKSTATION_RUNNER_ID: "fixture",
        },
        timeout: 12_000,
        windowsHide: true,
      },
    );
    if (rejectRenewal) await assert.rejects(job, { code: 1 });
    else await job;
    assert.equal(
      (await readdir(directory)).includes("active-lease.json"),
      false,
    );
    assert.ok(trace.indexOf("begin") < trace.indexOf("local-start"));
    assert.ok(trace.indexOf("renew") < trace.indexOf("local-exit"));
    return { trace, received };
  } finally {
    await Promise.all([
      new Promise((resolve) => executor.close(resolve)),
      new Promise((resolve) => remote.close(resolve)),
    ]);
    await rm(directory, { recursive: true, force: true });
  }
}

test("the native transport forwards fenced events and a single verified draft after executor exit", async () => {
  const { trace, received } = await exerciseExecutor(false);
  assert.ok(trace.indexOf("local-exit") < trace.indexOf("result"));
  const results = received.filter(({ action }) => action === "result");
  assert.equal(results.length, 1);
  assert.equal(results[0].artifactBody, "Synthetic draft");
  assert.equal(results[0].nativeSessionId, "session-fixture");
  assert.deepEqual(
    received.filter(({ action }) => action === "event").map(({ type }) => type),
    ["started", "finished"],
  );
});

test("the Cursor transport preserves genuine events and one review artifact", async () => {
  const { trace, received } = await exerciseExecutor(false, "cursor");
  assert.ok(trace.indexOf("local-exit") < trace.indexOf("result"));
  const results = received.filter(({ action }) => action === "result");
  assert.equal(results.length, 1);
  assert.equal(results[0].artifactBody, "Synthetic draft");
  assert.equal(results[0].nativeSessionId, "session-fixture");
  assert.deepEqual(
    received.filter(({ action }) => action === "event").map(({ type }) => type),
    ["started", "finished"],
  );
});

test("a rejected renewal stops the executor before cleanup and clears the journal", async () => {
  const { trace } = await exerciseExecutor(true);
  assert.equal(trace.includes("result"), false);
  assert.ok(trace.indexOf("local-exit") < trace.indexOf("cleanup"));
});
