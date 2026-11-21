import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { promisify } from "node:util";
import { qualifyCursorSandbox } from "../scripts/cursor-sandbox-check.mjs";

const executeFile = promisify(execFile);

function fakeExecute(responses, calls) {
  return async (command, args, options) => {
    calls.push({ command, args, options });
    if (args[0] === "--preflight-only")
      calls[calls.length - 1].policy = JSON.parse(
        readFileSync(args[2], "utf8"),
      );
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  };
}

test("Cursor sandbox qualification passes only after both checks", async () => {
  const calls = [];
  const outcome = await qualifyCursorSandbox({
    executable: "/opt/cursor/cursorsandbox",
    execute: fakeExecute(
      [
        { code: 0, stdout: "", stderr: "" },
        { code: 0, stdout: "MOMENTUM_SANDBOX_EXECUTED\n", stderr: "" },
      ],
      calls,
    ),
  });
  assert.equal(outcome.qualified, true);
  assert.equal(outcome.reason, "passed");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.env.PATH, "/usr/bin:/bin");
  assert.equal(calls[0].options.env.HTTP_PROXY, undefined);
  const policy = calls[0].policy;
  assert.match(policy.sandbox.cwd, /workspace/);
  assert.match(calls[1].args.join(" "), /workspace/);
  assert.deepEqual(calls[0].args.slice(0, 3), [
    "--preflight-only",
    "--policy",
    calls[0].args[2],
  ]);
  assert.match(calls[1].args.join(" "), /MOMENTUM_SANDBOX_EXECUTED/);
});

test("unsupported preflight fails closed and never runs a canary", async () => {
  const calls = [];
  const outcome = await qualifyCursorSandbox({
    execute: fakeExecute(
      [{ code: 2, stdout: "", stderr: "unsupported" }],
      calls,
    ),
  });
  assert.deepEqual(outcome, {
    qualified: false,
    reason: "preflight_failed",
    preflight: { exitCode: 2, signal: null },
  });
  assert.equal(calls.length, 1);
});

test("missing helper is reported without exposing a path", async () => {
  const calls = [];
  const error = Object.assign(new Error("missing"), { code: "ENOENT" });
  const outcome = await qualifyCursorSandbox({
    executable: "/private/provider/cursorsandbox",
    execute: fakeExecute([error], calls),
  });
  assert.deepEqual(outcome, {
    qualified: false,
    reason: "missing_helper",
    preflight: { exitCode: null, signal: null },
  });
  assert.doesNotMatch(JSON.stringify(outcome), /private|cursor/);
});

test("a boundary canary failure never qualifies the runtime", async () => {
  const calls = [];
  const outcome = await qualifyCursorSandbox({
    execute: fakeExecute(
      [
        { code: 0, stdout: "", stderr: "" },
        { code: 41, stdout: "", stderr: "" },
      ],
      calls,
    ),
  });
  assert.equal(outcome.qualified, false);
  assert.equal(outcome.reason, "boundary_failed");
  assert.equal(outcome.execution.exitCode, 41);
});

test("preflight timeout fails closed", async () => {
  const calls = [];
  const error = Object.assign(new Error("timeout"), {
    killed: true,
    signal: "SIGKILL",
  });
  const outcome = await qualifyCursorSandbox({
    execute: fakeExecute([error], calls),
  });
  assert.equal(outcome.qualified, false);
  assert.equal(outcome.reason, "preflight_timeout");
  assert.equal(outcome.preflight.signal, "SIGKILL");
});

test(
  "an unsandboxed Linux command fails the boundary canary",
  { skip: process.platform !== "linux" && "Linux-only boundary proof" },
  async () => {
    const calls = [];
    const outcome = await qualifyCursorSandbox({
      executable: "/bin/sh",
      execute: async (command, args, options) => {
        calls.push({ command, args, options });
        if (args[0] === "--preflight-only")
          return { code: 0, stdout: "", stderr: "" };
        const [program, ...argv] = args.slice(args.indexOf("--") + 1);
        return executeFile(program, argv, options);
      },
    });
    assert.equal(outcome.qualified, false);
    assert.equal(outcome.reason, "boundary_failed");
    assert.equal(outcome.execution.exitCode, 41);
  },
);
