import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import {
  codexEvents,
  CURSOR_CLI_MODEL,
  cursorEvents,
  verifyCodexThread,
} from "../ops/workstation/native-events.mjs";
import {
  CODEX_MODEL,
  CURSOR_MODEL,
  NATIVE_MAX_INPUT_BYTES,
  probeProvider,
  providerDescriptor,
  runProvider,
} from "../ops/workstation/native-process.mjs";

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
  assert.throws(
    () =>
      cursorEvents().accept({
        ...cursorStart,
        model: `${CURSOR_CLI_MODEL}-fast`,
      }),
    /Grok 4.7/,
  );
  assert.equal(
    cursorEvents().accept({ ...cursorStart, model: CURSOR_CLI_MODEL }).type,
    "harness_started",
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

test("the Cursor subprocess delivers a draft after a verified exit and reports safe failure details", async (t) => {
  const previous = process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
  process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = "1";
  t.after(() => {
    if (previous === undefined)
      delete process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
    else process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = previous;
  });

  const fixtureResult = {
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: "fixture",
    result: "The fixture gate closes Tuesday.",
  };
  const fixtureSecret = "fixture-secret-for-redaction-test";
  function simulate(events, { stderr = [], code = 0, ...options } = {}) {
    const trace = [];
    const diagnostics = [];
    const controller = new AbortController();
    const run = runProvider("cursor", "Synthetic fixture prompt", {
      activation: "verified",
      version: "fixture-cursor",
      profile:
        process.platform === "win32"
          ? "C:/profiles/cursor"
          : "/profiles/cursor",
      allowanceGate: true,
      env: { CURSOR_API_KEY: fixtureSecret },
      executable: "agent",
      signal: controller.signal,
      probe: async () => ({
        available: true,
        model: CURSOR_MODEL,
        version: "fixture-cursor",
      }),
      onEvent: ({ type }) => {
        trace.push(type);
      },
      onDiagnostic: (detail) => diagnostics.push(detail),
      spawn(command, args, settings) {
        assert.equal(command, "agent");
        assert.deepEqual(args, [
          "--print",
          "--trust",
          "--output-format",
          "stream-json",
          "--mode",
          "ask",
          "--sandbox",
          "enabled",
          "--model",
          CURSOR_CLI_MODEL,
          "Synthetic fixture prompt",
        ]);
        assert.equal(settings.stdio[0], "ignore");
        assert.equal(settings.env.CURSOR_API_KEY, undefined);
        const child = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          exitCode: null,
          signalCode: null,
          kill(signal) {
            if (child.signalCode || child.exitCode !== null) return;
            child.signalCode = signal;
            trace.push("exit");
            child.emit("close", null, signal);
          },
        });
        queueMicrotask(() => {
          for (const chunk of stderr) child.stderr.write(chunk);
          for (const event of events)
            child.stdout.write(JSON.stringify(event) + "\n");
          if (options.cancel) controller.abort();
          if (options.waitForStop || child.signalCode) return;
          child.exitCode = code;
          trace.push("exit");
          child.emit("close", code, null);
        });
        return child;
      },
      timeoutMs: options.waitForStop ? 30 : 500,
    });
    return { run, trace, diagnostics };
  }

  await t.test(
    "forwards the genuine start, assistant step and successful finish",
    async () => {
      const { run, trace, diagnostics } = simulate([
        { ...cursorStart, model: CURSOR_CLI_MODEL },
        { type: "assistant", session_id: "fixture" },
        fixtureResult,
      ]);
      assert.deepEqual(await run, {
        body: fixtureResult.result,
        nativeSessionId: "fixture",
      });
      assert.deepEqual(
        trace.filter((event) => event !== "exit"),
        ["harness_started", "harness_step", "harness_finished"],
      );
      assert.ok(trace.indexOf("exit") < trace.indexOf("harness_finished"));
      assert.deepEqual(diagnostics, []);
    },
  );

  for (const [name, events, options, expected] of [
    [
      "proxy denial with split stderr chunks",
      [],
      { code: 1, stderr: ["ERR_ACCESS_", `DENIED ${fixtureSecret}`] },
      { phase: "startup", category: "proxy_denied", exitCode: 1, signal: null },
    ],
    [
      "rejected init model",
      [{ ...cursorStart, model: fixtureSecret }],
      {},
      {
        phase: "startup",
        category: "model_mismatch",
        exitCode: null,
        signal: "SIGTERM",
      },
    ],
    [
      "tool request in a verified session",
      [cursorStart, { type: "tool_call", body: fixtureSecret }, fixtureResult],
      {},
      {
        phase: "stream",
        category: "unsupported_tool",
        exitCode: null,
        signal: "SIGTERM",
      },
    ],
    [
      "unsuccessful exit after a terminal result",
      [cursorStart, fixtureResult],
      { code: 1 },
      { phase: "exit", category: "nonzero_exit", exitCode: 1, signal: null },
    ],
    [
      "timed out",
      [],
      { waitForStop: true },
      {
        phase: "startup",
        category: "timeout",
        exitCode: null,
        signal: "SIGTERM",
      },
    ],
    [
      "cancelled",
      [],
      { cancel: true, waitForStop: true },
      {
        phase: "startup",
        category: "cancelled",
        exitCode: null,
        signal: "SIGTERM",
      },
    ],
  ]) {
    await t.test(name, async () => {
      const { run, trace, diagnostics } = simulate(events, options);
      await assert.rejects(run, /without a verified draft/);
      assert.ok(!trace.includes("harness_finished"));
      assert.deepEqual(diagnostics, [expected]);
      assert.ok(!JSON.stringify(diagnostics).includes(fixtureSecret));
    });
  }
});

test("Cursor readiness installs the drafting policy and requires the exact non-fast model", async () => {
  const previous = process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
  process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = "1";
  const responses = {
    "--version": "fixture-cursor",
    status: "Logged in",
    models: `${CURSOR_CLI_MODEL}-fast`,
  };
  const options = {
    activation: "verified",
    version: "fixture-cursor",
    profile:
      process.platform === "win32" ? "C:/profiles/cursor" : "/profiles/cursor",
    executable: "agent",
    allowanceGate: true,
    spawn(command, args, { cwd, env, stdio }) {
      if (
        command.endsWith("cursorsandbox") ||
        command.endsWith("cursorsandbox.exe")
      ) {
        assert.equal(command, "/opt/cursor/cursorsandbox");
        assert.deepEqual(env, {
          HOME: cwd,
          PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
          TMPDIR: "/tmp",
          TEMP: "/tmp",
          TMP: "/tmp",
        });
        assert.deepEqual(stdio, ["ignore", "ignore", "ignore"]);
        assert.deepEqual(args.slice(0, 3), [
          "--preflight-only",
          "--policy",
          join(cwd, "momentum-sandbox-policy.json"),
        ]);
        const child = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          exitCode: null,
          signalCode: null,
        });
        queueMicrotask(() => {
          child.exitCode = 0;
          child.emit("close", 0, null);
        });
        return child;
      }
      const [action] = args;
      assert.ok(Object.hasOwn(responses, action));
      if (action === "status") {
        const { permissions } = JSON.parse(
          readFileSync(join(cwd, ".cursor", "cli.json"), "utf8"),
        );
        assert.deepEqual(permissions.allow, []);
        for (const rule of [
          "Shell(*)",
          "Read(**)",
          "Write(**)",
          "WebFetch(*)",
          "Mcp(*:*)",
        ])
          assert.ok(permissions.deny.includes(rule));
      }
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        exitCode: null,
      });
      queueMicrotask(() => {
        child.stdout.end(responses[action]);
        child.exitCode = 0;
        child.emit("close", 0, null);
      });
      return child;
    },
  };
  try {
    const diagnostics = [];
    await assert.rejects(
      runProvider("cursor", "Synthetic fixture prompt", {
        ...options,
        cwd: process.cwd(),
      }),
      /requires a fresh Momentum workspace/,
    );
    await assert.rejects(
      runProvider("cursor", "Synthetic fixture prompt", {
        ...options,
        onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      }),
      /without a verified draft/,
    );
    assert.deepEqual(diagnostics, [
      {
        phase: "readiness",
        category: "model_mismatch",
        exitCode: 0,
        signal: null,
      },
    ]);
    responses.models += "\n" + CURSOR_CLI_MODEL;
    assert.equal((await probeProvider("cursor", options)).available, true);
  } finally {
    if (previous === undefined)
      delete process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
    else process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = previous;
  }
});

test("Cursor sandbox preflight fails closed before account or model probes", async () => {
  const previous = process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
  process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = "1";
  const calls = [];
  const diagnostics = [];
  try {
    await assert.rejects(
      runProvider("cursor", "Synthetic fixture prompt", {
        activation: "verified",
        version: "fixture-cursor",
        profile:
          process.platform === "win32"
            ? "C:/profiles/cursor"
            : "/profiles/cursor",
        executable: "agent",
        allowanceGate: true,
        onDiagnostic: (value) => diagnostics.push(value),
        spawn(command, args) {
          calls.push({ command, args });
          const child = Object.assign(new EventEmitter(), {
            stdout: new PassThrough(),
            stderr: new PassThrough(),
            exitCode: null,
            signalCode: null,
          });
          queueMicrotask(() => {
            child.exitCode = command.includes("cursorsandbox") ? 2 : 0;
            child.emit("close", child.exitCode, null);
          });
          return child;
        },
      }),
      { code: "cursor_sandbox_unavailable", status: "blocked" },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, "/opt/cursor/cursorsandbox");
    assert.deepEqual(diagnostics, [
      { phase: "readiness", category: "sandbox", exitCode: 2, signal: null },
    ]);
  } finally {
    if (previous === undefined)
      delete process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
    else process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = previous;
  }
});

test("Cursor sandbox preflight reports a missing helper without starting the provider", async () => {
  const previous = process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
  process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = "1";
  const calls = [];
  const diagnostics = [];
  try {
    await assert.rejects(
      runProvider("cursor", "Synthetic fixture prompt", {
        activation: "verified",
        version: "fixture-cursor",
        profile:
          process.platform === "win32"
            ? "C:/profiles/cursor"
            : "/profiles/cursor",
        executable: "agent",
        allowanceGate: true,
        onDiagnostic: (value) => diagnostics.push(value),
        spawn(command) {
          calls.push(command);
          throw Object.assign(new Error("missing helper"), { code: "ENOENT" });
        },
      }),
      /without a verified draft/,
    );
    assert.deepEqual(calls, ["/opt/cursor/cursorsandbox"]);
    assert.deepEqual(diagnostics, [
      { phase: "readiness", category: "sandbox", exitCode: null, signal: null },
    ]);
  } finally {
    if (previous === undefined)
      delete process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
    else process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = previous;
  }
});

test("Cursor sandbox preflight distinguishes timeout and cancellation before provider startup", async (t) => {
  const previous = process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
  process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = "1";
  try {
    for (const [name, mode, expected] of [
      ["timeout", "timeout", "timeout"],
      ["cancelled", "cancel", "cancelled"],
    ]) {
      await t.test(name, async () => {
        const controller = new AbortController();
        const calls = [];
        const diagnostics = [];
        const run = runProvider("cursor", "Synthetic fixture prompt", {
          activation: "verified",
          version: "fixture-cursor",
          profile:
            process.platform === "win32"
              ? "C:/profiles/cursor"
              : "/profiles/cursor",
          executable: "agent",
          allowanceGate: true,
          signal: controller.signal,
          sandboxTimeoutMs: mode === "timeout" ? 1 : 500,
          onDiagnostic: (value) => diagnostics.push(value),
          spawn(command) {
            calls.push(command);
            const child = Object.assign(new EventEmitter(), {
              stdout: new PassThrough(),
              stderr: new PassThrough(),
              exitCode: null,
              signalCode: null,
              kill(signal) {
                if (child.exitCode !== null || child.signalCode !== null)
                  return;
                child.signalCode = signal;
                child.emit("close", null, signal);
              },
            });
            if (mode === "cancel") setTimeout(() => controller.abort(), 5);
            return child;
          },
        });
        await assert.rejects(run, (error) => {
          assert.equal(
            error.code,
            mode === "cancel" ? undefined : "cursor_sandbox_unavailable",
          );
          return true;
        });
        assert.deepEqual(calls, ["/opt/cursor/cursorsandbox"]);
        assert.deepEqual(diagnostics, [
          {
            phase: "readiness",
            category: expected,
            exitCode: null,
            signal: "SIGTERM",
          },
        ]);
      });
    }
  } finally {
    if (previous === undefined)
      delete process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
    else process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = previous;
  }
});

test("native process activation fails closed until the verified runner opts in", async () => {
  assert.deepEqual(providerDescriptor("codex"), {
    id: "codex",
    model: CODEX_MODEL,
    executable: "codex",
  });
  assert.deepEqual(providerDescriptor("cursor"), {
    id: "cursor",
    model: CURSOR_MODEL,
    executable: "agent",
  });
  await assert.rejects(
    runProvider("codex", "Synthetic prompt", { version: "fixture" }),
    /unavailable|disabled/,
  );
  await assert.rejects(
    probeProvider("cursor", {
      activation: "verified",
      version: "fixture",
      expectedVersion: "fixture",
      profile: "/profiles/cursor",
    }),
    /disabled|probe/,
  );
});

test("native probe binds provider, model, and pinned runtime without starting a process", async () => {
  const previous = process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
  process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = "1";
  try {
    const seen = [];
    const result = await probeProvider("codex", {
      activation: "verified",
      version: "codex-fixture-1",
      expectedVersion: "codex-fixture-1",
      profile: "/profiles/codex",
      probe: async (value) => {
        seen.push(value);
        return {
          available: true,
          model: CODEX_MODEL,
          version: "codex-fixture-1",
        };
      },
    });
    assert.deepEqual(result, {
      available: true,
      adapterId: "codex",
      model: CODEX_MODEL,
      version: "codex-fixture-1",
    });
    assert.deepEqual(seen, [
      { adapterId: "codex", model: CODEX_MODEL, version: "codex-fixture-1" },
    ]);
  } finally {
    if (previous === undefined)
      delete process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
    else process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = previous;
  }
});

test("native input is bounded before a provider process can start", async () => {
  const previous = process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
  process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = "1";
  try {
    await assert.rejects(
      runProvider("codex", "x".repeat(NATIVE_MAX_INPUT_BYTES + 1), {
        activation: "verified",
        version: "fixture",
        expectedVersion: "fixture",
        profile: "/profiles/codex",
        spawn: () => {
          throw new Error("The process must not start for oversized input.");
        },
      }),
      /size limit/,
    );
  } finally {
    if (previous === undefined)
      delete process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
    else process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = previous;
  }
});

test("Codex process adapter uses the fixed read-only App Server flow", async () => {
  const previous = process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
  process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = "1";
  const calls = [];
  let fake;
  const spawn = (command, args, options) => {
    calls.push({ command, args, options });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    fake = {
      stdin,
      stdout,
      stderr,
      exitCode: null,
      kill() {
        if (fake.exitCode === null) {
          fake.exitCode = 0;
          fake.emit("close", 0);
        }
      },
      once: (...args) => fakeEmitter.once(...args),
      on: (...args) => fakeEmitter.on(...args),
      emit: (...args) => fakeEmitter.emit(...args),
    };
    stdin.on("end", () => fake.kill());
    const fakeEmitter = new (class extends EventTarget {
      #listeners = new Map();
      on(name, listener) {
        const list = this.#listeners.get(name) ?? [];
        list.push(listener);
        this.#listeners.set(name, list);
        return this;
      }
      once(name, listener) {
        const once = (...values) => {
          this.remove(name, once);
          listener(...values);
        };
        return this.on(name, once);
      }
      remove(name, listener) {
        this.#listeners.set(
          name,
          (this.#listeners.get(name) ?? []).filter((item) => item !== listener),
        );
      }
      emit(name, ...values) {
        for (const listener of this.#listeners.get(name) ?? [])
          listener(...values);
      }
    })();
    stdin.on("data", (chunk) => {
      for (const line of chunk.toString().trim().split("\n")) {
        const request = JSON.parse(line);
        if (request.method === "initialize")
          stdout.write(JSON.stringify({ id: 0, result: {} }) + "\n");
        if (request.method === "account/read")
          stdout.write(
            JSON.stringify({
              id: 1,
              result: { account: { type: "chatgpt" } },
            }) + "\n",
          );
        if (request.method === "thread/start")
          stdout.write(
            JSON.stringify({
              id: 2,
              result: {
                model: CODEX_MODEL,
                thread: { id: "thr_process", ephemeral: true },
              },
            }) + "\n",
          );
        if (request.method === "turn/start") {
          assert.deepEqual(request.params.input, [
            {
              type: "text",
              text: "Read the selected source.",
              text_elements: [],
            },
          ]);
          assert.equal(request.params.serviceTierForTurn, "default");
          stdout.write(
            JSON.stringify({
              method: "turn/started",
              params: { threadId: "thr_process", turn: { id: "turn_process" } },
            }) + "\n",
          );
          stdout.write(
            JSON.stringify({
              id: 3,
              result: { turn: { id: "turn_process" } },
            }) + "\n",
          );
          stdout.write(
            JSON.stringify({
              method: "item/completed",
              params: {
                threadId: "thr_process",
                turnId: "turn_process",
                item: { type: "agentMessage", text: "Verified draft" },
              },
            }) + "\n",
          );
          stdout.write(
            JSON.stringify({
              method: "turn/completed",
              params: {
                threadId: "thr_process",
                turn: { id: "turn_process", status: "completed" },
              },
            }) + "\n",
          );
        }
      }
    });
    return fake;
  };
  try {
    const events = [];
    const result = await runProvider("codex", "Read the selected source.", {
      activation: "verified",
      version: "codex-fixture-1",
      expectedVersion: "codex-fixture-1",
      profile: "/profiles/codex",
      spawn,
      allowanceGate: true,
      probe: async () => ({
        available: true,
        model: CODEX_MODEL,
        version: "codex-fixture-1",
      }),
      onEvent: (event) => events.push(event.type),
    });
    assert.equal(result.body, "Verified draft");
    assert.equal(result.nativeSessionId, "thr_process");
    assert.deepEqual(events, [
      "harness_started",
      "harness_step",
      "harness_finished",
    ]);
    assert.equal(calls[0].command, "codex");
    assert.deepEqual(calls[0].args, [
      "app-server",
      "--stdio",
      "--strict-config",
      "--config",
      "features.shell_tool=false",
      "--config",
      'web_search="disabled"',
      "--config",
      'approval_policy="never"',
      "--config",
      'sandbox_mode="read-only"',
    ]);
    assert.equal(calls[0].options.windowsHide, true);
  } finally {
    if (previous === undefined)
      delete process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
    else process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = previous;
    fake?.kill();
  }
});
