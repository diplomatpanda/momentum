import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { promisify } from "node:util";
import { test } from "node:test";

const execute = promisify(execFile);

async function relayFixture(mode = "fixture") {
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const payload = body ? JSON.parse(body) : {};
    requests.push({ headers: request.headers, payload });
    response.setHeader("content-type", "application/json");
    if (payload.action === "heartbeat")
      return response.end(JSON.stringify({ ok: true }));
    if (payload.action === "poll") {
      const assigned = !requests.some(
        (entry) => entry.payload.action === "poll" && entry !== requests.at(-1),
      );
      return response.end(
        JSON.stringify({
          ok: true,
          assignment: assigned
            ? {
                requestId: "00000000-0000-4000-8000-000000000001",
                runId: "00000000-0000-4000-8000-000000000002",
                executionKey: "00000000-0000-4000-8000-000000000003",
                leaseToken: "00000000-0000-4000-8000-000000000004",
                adapterId: "fixture",
                model: "fixture/workstation",
                runtimeVersion: "fixture-1",
                input: { scope: { goal: "fixture" } },
              }
            : null,
        }),
      );
    }
    if (["renew", "event", "result", "cleanup"].includes(payload.action))
      return response.end(JSON.stringify({ ok: true }));
    response.statusCode = 400;
    response.end(JSON.stringify({ error: "unsupported" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}/api/runner/v1`;
  try {
    await execute(
      process.execPath,
      ["scripts/workstation-relay.mjs", "--once"],
      {
        env: {
          ...process.env,
          MOMENTUM_RUNNER_URL: url,
          MOMENTUM_WORKSTATION_RUNNER_TOKEN:
            "fixture-token-for-local-tests-only",
          MOMENTUM_WORKSTATION_RUNNER_ID: "fixture",
          MOMENTUM_RELAY_EXECUTION_MODE: mode,
          MOMENTUM_ALLOW_RELAY_FIXTURES: "1",
        },
        windowsHide: true,
      },
    );
  } finally {
    server.close();
  }
  return requests;
}

test("workstation relay is outbound-only and posts a fixture result", async () => {
  const requests = await relayFixture("fixture");
  assert.deepEqual(
    requests.map(({ payload }) => payload.action),
    ["heartbeat", "poll", "renew", "event", "event", "result"],
  );
  assert.ok(
    requests.every(
      ({ headers }) =>
        headers.authorization === "Bearer fixture-token-for-local-tests-only",
    ),
  );
  assert.deepEqual(
    requests.find(({ payload }) => payload.action === "heartbeat").payload
      .adapters,
    [
      {
        id: "fixture",
        model: "fixture/workstation",
        version: "fixture-1",
        available: true,
        capabilities: ["read_library", "write_draft"],
      },
    ],
  );
  assert.equal(
    requests.find(({ payload }) => payload.action === "event").payload.type,
    "started",
  );
  const result = requests.find(
    ({ payload }) => payload.action === "result",
  ).payload;
  assert.equal(result.status, "completed");
  assert.equal(result.artifactBody, "Simulated workstation draft.");
});

test("workstation relay blocks provider execution by default", async () => {
  const requests = await relayFixture("blocked");
  assert.deepEqual(
    requests.find(({ payload }) => payload.action === "heartbeat").payload
      .adapters,
    [],
  );
  const result = requests.find(
    ({ payload }) => payload.action === "result",
  ).payload;
  assert.equal(result.status, "blocked");
  assert.equal(
    requests.some(({ payload }) => payload.action === "event"),
    false,
  );
});
